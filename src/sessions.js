import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomic, hash, readJSON, manifest, safeFile, within } from './files.js';
import { dependencies, discover, editSource, nodesFor, parseJS } from './adapters.js';

export class Sessions {
  constructor(dataDir) { this.dataDir = dataDir; }
  folder(id) { if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID.'); return path.join(this.dataDir, 'sessions', id); }
  async save(session) { await atomic(path.join(this.folder(session.id), 'state.json'), JSON.stringify(session, null, 2)); }
  async event(session, type, details = {}) {
    const record = { id: crypto.randomUUID(), sessionId: session.id, time: new Date().toISOString(), type, ...details };
    const file = await fs.open(path.join(this.folder(session.id), 'events.jsonl'), 'a');
    try { await file.write(JSON.stringify(record) + '\n'); await file.sync(); } finally { await file.close(); }
    return record;
  }
  async history(session) {
    const raw = await fs.readFile(path.join(this.folder(session.id), 'events.jsonl'), 'utf8');
    return raw.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return { type: 'interrupted-log-record', time: '', details: 'An incomplete final record needs review.' }; } });
  }
  async index() { return readJSON(path.join(this.dataDir, 'index.json'), {}); }
  key(root, page) { return hash(path.resolve(root).toLowerCase() + ':' + page); }
  async open(root, page, newSession = false) {
    root = await fs.realpath(root);
    const project = await discover(root);
    if (!project.pages.some(p => p.file === page)) throw new Error('Choose a discovered page.');
    const index = await this.index();
    const key = this.key(root, page);
    if (index[key] && !newSession) {
      const session = await readJSON(path.join(this.folder(index[key]), 'state.json'));
      if (!session) throw new Error('Saved session is missing. It will not be silently replaced.');
      await this.event(session, 'session-resumed');
      return session;
    }
    if (index[key]) {
      const previous = await readJSON(path.join(this.folder(index[key]), 'state.json'));
      if (Object.keys(previous.staged).length) throw new Error('Apply or Discard pending edits before choosing New Session.');
    }
    const deps = await dependencies(root, page, project);
    const before = await manifest(root, deps.files);
    const session = { id: crypto.randomUUID(), root, page, route: project.pages.find(p => p.file === page).route,
      created: new Date().toISOString(), checkpoint: { id: crypto.randomUUID(), files: before, policy: deps.policy, unresolved: deps.unresolved },
      tracked: { ...before }, staged: {}, validation: null, transactions: [], recovery: null, previousSession: index[key] || null };
    const blobs = path.join(this.folder(session.id), 'blobs');
    await fs.mkdir(blobs, { recursive: true });
    for (const [file, digest] of Object.entries(before)) {
      const bytes = await fs.readFile(await safeFile(root, file));
      if (hash(bytes) !== digest) throw new Error('Source changed during checkpoint capture. Retry opening the page.');
      await atomic(path.join(blobs, digest), bytes);
    }
    if (JSON.stringify(before) !== JSON.stringify(await manifest(root, deps.files))) throw new Error('Source changed during checkpoint capture.');
    await this.save(session);
    await this.event(session, 'session-created', { page, checkpointId: session.checkpoint.id, fileCount: deps.files.length });
    index[key] = session.id;
    await atomic(path.join(this.dataDir, 'index.json'), JSON.stringify(index, null, 2));
    return session;
  }
  async source(session, file) {
    return session.staged[file]?.after ?? fs.readFile(await safeFile(session.root, file), 'utf8');
  }
  async stage(session, { file, id, property, value, variant, occurrences, scope }, project) {
    if (!session.checkpoint.files[file]) throw new Error('This file is outside the initial checkpoint. Start a New Session after updating dependency coverage.');
    if (occurrences > 1 && scope !== 'all-occurrences') throw new Error('This source renders multiple elements. Explicitly choose All occurrences, or cancel. Instance-only edits require a component-specific adapter.');
    const current = await fs.readFile(await safeFile(session.root, file), 'utf8');
    if (hash(current) !== session.tracked[file]) throw new Error('Source changed outside this session. Discard pending edits and start New Session to capture the current state.');
    const before = session.staged[file]?.before ?? current;
    const text = await this.source(session, file);
    const after = editSource(file, text, id, property, value, { variant, tailwind: project.tailwind });
    const target = nodesFor(file, text).find(n => n.id === id);
    await this.event(session, 'preview-edit-intent', { file, element: id, property, value, variant, scope, label: target.label });
    session.staged[file] = { before, after, intents: [...(session.staged[file]?.intents || []), { id, property, value, variant, scope }] };
    session.validation = null;
    await this.save(session);
    await this.event(session, 'preview-edited', { file, element: id, property, value, variant, scope });
  }
  async discard(session) {
    await this.event(session, 'discard-intent', { files: Object.keys(session.staged) });
    session.staged = {}; session.validation = null;
    await this.save(session);
    await this.event(session, 'discarded');
  }
  async fingerprint(session) {
    const current = await manifest(session.root, Object.keys(session.checkpoint.files));
    return hash(JSON.stringify({ current, staged: session.staged }));
  }
  async conflicts(session) {
    const issues = [];
    for (const [file, expected] of Object.entries(session.tracked)) {
      try { if (hash(await fs.readFile(await safeFile(session.root, file))) !== expected) issues.push(file); }
      catch { issues.push(file); }
    }
    return issues;
  }
  async transact(session, changes, type) {
    if (session.recovery) throw new Error('An interrupted source transaction needs recovery review before any writes.');
    for (const [file, c] of Object.entries(changes)) {
      if (hash(await fs.readFile(await safeFile(session.root, file))) !== hash(c.before)) throw new Error(`Source conflict: ${file}. Nothing was written.`);
    }
    const transaction = { id: crypto.randomUUID(), type, time: new Date().toISOString(), changes, status: 'prepared' };
    session.recovery = transaction;
    await this.save(session);
    await this.event(session, type + '-intent', { transactionId: transaction.id, files: Object.keys(changes) });
    try {
      for (const [file, c] of Object.entries(changes)) {
        const target = await safeFile(session.root, file);
        if (hash(await fs.readFile(target)) !== hash(c.before)) throw new Error(`Source conflict during write: ${file}`);
        await atomic(target, c.after);
      }
      for (const [file, c] of Object.entries(changes)) session.tracked[file] = hash(c.after);
      transaction.status = 'complete'; session.transactions.push(transaction); session.recovery = null;
      session.staged = {}; session.validation = null;
      await this.save(session);
      await this.event(session, type + '-completed', { transactionId: transaction.id });
      return transaction;
    } catch (error) {
      await this.event(session, type + '-interrupted', { transactionId: transaction.id, message: error.message });
      throw new Error('Source transaction interrupted. Original before/after contents are saved; inspect Recovery before continuing. ' + error.message);
    }
  }
  async apply(session) {
    if (!Object.keys(session.staged).length) throw new Error('No pending edits.');
    if (session.validation?.status !== 'pass' || session.validation.fingerprint !== await this.fingerprint(session)) throw new Error('Run protection checks on the current candidate before applying.');
    const conflicts = await this.conflicts(session);
    if (conflicts.length) throw new Error('External source changes: ' + conflicts.join(', '));
    return this.transact(session, session.staged, 'apply');
  }
  async undo(session) {
    if (Object.keys(session.staged).length) throw new Error('Apply or Discard the preview before Undo.');
    const transaction = [...session.transactions].reverse().find(t => t.type === 'apply' && !t.undone);
    if (!transaction) throw new Error('No applied edit to undo.');
    const changes = Object.fromEntries(Object.entries(transaction.changes).map(([f, c]) => [f, { before: c.after, after: c.before }]));
    const result = await this.transact(session, changes, 'undo');
    transaction.undone = result.id; await this.save(session);
  }
  async restorePreview(session) {
    const changes = {};
    for (const [file, digest] of Object.entries(session.checkpoint.files)) {
      const before = await fs.readFile(await safeFile(session.root, file));
      if (hash(before) !== digest) changes[file] = { before: before.toString('base64'), after: (await fs.readFile(path.join(this.folder(session.id), 'blobs', digest))).toString('base64') };
    }
    return { files: Object.keys(changes), conflicts: await this.conflicts(session), checkpoint: session.checkpoint.id };
  }
  async restore(session, checkpoint) {
    if (checkpoint !== session.checkpoint.id) throw new Error('Review the current checkpoint before restoring.');
    if (Object.keys(session.staged).length) throw new Error('Apply or Discard pending edits before Restore.');
    const conflicts = await this.conflicts(session);
    if (conflicts.length) throw new Error('Restore would overwrite external changes: ' + conflicts.join(', '));
    const changes = {};
    for (const [file, digest] of Object.entries(session.checkpoint.files)) {
      const before = await fs.readFile(await safeFile(session.root, file));
      if (hash(before) === digest) continue;
      // Editor transactions only touch text sources; binary dependencies are checked, never rewritten blindly.
      if (!/\.(html?|[jt]sx?|css)$/.test(file)) throw new Error('A non-editable dependency changed; resolve it externally before restoring.');
      changes[file] = { before: before.toString('utf8'), after: await fs.readFile(path.join(this.folder(session.id), 'blobs', digest), 'utf8') };
    }
    if (!Object.keys(changes).length) throw new Error('Source already matches this checkpoint.');
    await this.transact(session, changes, 'restore');
    for (const transaction of session.transactions) if (transaction.type === 'apply' && !transaction.undone) transaction.undone = 'checkpoint-restored';
    await this.save(session);
  }
  async recover(session) {
    const tx = session.recovery;
    if (!tx) throw new Error('No interrupted transaction.');
    // Only roll back files still equal to this transaction's before/after versions.
    for (const [file, c] of Object.entries(tx.changes)) {
      const digest = hash(await fs.readFile(await safeFile(session.root, file)));
      if (digest !== hash(c.before) && digest !== hash(c.after)) throw new Error(`Recovery conflict: ${file}. Preserve the journal and resolve manually.`);
    }
    for (const [file, c] of Object.entries(tx.changes)) {
      await atomic(await safeFile(session.root, file), c.before);
      session.tracked[file] = hash(c.before);
    }
    session.recovery = null; session.validation = null;
    await this.save(session); await this.event(session, 'transaction-recovered', { transactionId: tx.id });
  }
}
