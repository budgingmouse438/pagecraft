import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Sessions } from './sessions.js';
import { Runtime } from './runtime.js';
import { discover, parseJS, properties } from './adapters.js';
import { guard } from './guard.js';
import { hash, safeFile, within, atomic, readJSON } from './files.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PAGECRAFT_PORT || 4317);
const origin = `http://127.0.0.1:${port}`;
const token = crypto.randomBytes(32).toString('hex');
const channel = crypto.randomBytes(24).toString('hex');
const dataDir = path.resolve(process.env.PAGECRAFT_DATA || path.join(appRoot, '.pagecraft'));
const sessions = new Sessions(dataDir);
let project = null, session = null, status = 'Connect a project', busy = false;
const runtime = new Runtime(dataDir, origin, channel, text => status = text);
let queue = Promise.resolve();
const send = (res, value, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
async function body(req) {
  let raw = ''; for await (const bytes of req) { raw += bytes; if (raw.length > 100000) throw new Error('Request too large.'); }
  return raw ? JSON.parse(raw) : {};
}
async function state() {
  return { project: project && { name: project.name, root: project.root, kind: project.kind, tailwind: project.tailwind, pages: project.pages, warnings: project.warnings, scripts: project.scripts },
    session: session && { id: session.id, page: session.page, created: session.created, checkpoint: session.checkpoint, staged: session.staged,
      validation: session.validation, recovery: session.recovery && { id: session.recovery.id, files: Object.keys(session.recovery.changes) }, previousSession: session.previousSession,
      history: (await sessions.history(session)).slice(-150), conflicts: await sessions.conflicts(session), undoAvailable: session.transactions.some(t => t.type === 'apply' && !t.undone) },
    previewUrl: runtime.ready && session ? runtime.url('candidate', session.route) : null, previewOrigin: runtime.url('candidate').replace(/\/$/, ''), channel,
    ready: !!runtime.ready, status, busy, nodes: runtime.nodes.candidate || [], properties };
}
async function action(route, data) {
  if (route === '/api/demo') return { project: await discover(path.join(appRoot, 'examples/static')) };
  if (route === '/api/discover') {
    if (typeof data.root !== 'string' || !path.isAbsolute(data.root)) throw new Error('Enter an absolute project folder path.');
    const found = await discover(await fs.realpath(data.root));
    return { project: { name: found.name, root: found.root, kind: found.kind, pages: found.pages, warnings: found.warnings } };
  }
  if (route === '/api/connect') {
    if (session && Object.keys(session.staged).length && (path.resolve(data.root) !== session.root || data.page !== session.page)) throw new Error('Apply or Discard pending edits before connecting another page.');
    const next = await sessions.open(data.root, data.page);
    project = await discover(next.root); session = next;
    runtime.ready = false;
    await atomic(path.join(dataDir, 'last.json'), JSON.stringify({ root: session.root, page: session.page }));
    try { await runtime.prepare(project, session); } catch (e) { status = e.message; }
    return state();
  }
  if (!session) throw new Error('Connect a project page first.');
  if (route === '/api/prepare') { await runtime.prepare(project, session, { install: true }); }
  else if (route === '/api/new-session') { session = await sessions.open(session.root, session.page, true); await runtime.refresh(session); }
  else if (route === '/api/stage') {
    if (!runtime.ready) throw new Error('Wait for the preview to be ready.');
    if (!runtime.nodes.candidate.some(n => n.id === data.id && n.file === data.file)) throw new Error('Select an element from the current preview.');
    await sessions.stage(session, data, project); await runtime.refresh(session);
  }
  else if (route === '/api/discard') { await sessions.discard(session); await runtime.refresh(session); }
  else if (route === '/api/apply') { await sessions.apply(session); await runtime.refresh(session); }
  else if (route === '/api/undo') { await sessions.undo(session); await runtime.refresh(session); }
  else if (route === '/api/restore-preview') return sessions.restorePreview(session);
  else if (route === '/api/restore') { await sessions.restore(session, data.checkpoint); await runtime.refresh(session); }
  else if (route === '/api/recover') { await sessions.recover(session); await runtime.refresh(session); }
  else if (route === '/api/event') {
    if (!['element-selected', 'viewport-changed', 'preview-reloaded', 'scope-changed', 'session-disconnected'].includes(data.type)) throw new Error('Unsupported event.');
    await sessions.event(session, data.type, { details: String(data.details || '').slice(0, 200) });
  }
  else if (route === '/api/validate') {
    if (!runtime.ready || !Object.keys(session.staged).length) throw new Error('Stage a preview edit before checking.');
    const fingerprint = await sessions.fingerprint(session);
    const conflict = await sessions.conflicts(session);
    if (conflict.length) throw new Error('External source changes require a New Session: ' + conflict.join(', '));
    const id = crypto.randomUUID();
    await sessions.event(session, 'validation-started', { reportId: id });
    status = 'Checking desktop, tablet, and mobile layouts…';
    let report;
    try {
      for (const [file, change] of Object.entries(session.staged)) if (/\.[jt]sx?$/.test(file)) parseJS(change.after);
      await runtime.refresh(session);
      report = await guard({ baselineUrl: runtime.url('baseline', session.route), candidateUrl: runtime.url('candidate', session.route), outputDir: path.join(sessions.folder(session.id), 'reports', id), intents: Object.values(session.staged).flatMap(s => s.intents) });
      const checks = await runtime.checks();
      report.projectChecks = checks;
      if (checks.some(c => c.status === 'fail')) report.status = 'fail';
      report.warnings.push(...checks.filter(c => c.status === 'unavailable').map(c => c.message));
      if (await sessions.fingerprint(session) !== fingerprint) { report.status = 'inconclusive'; report.warnings.push('Source changed while validation was running.'); }
    } catch (e) { report = { status: 'inconclusive', failures: [], scenarios: [], warnings: [e.message], projectChecks: [] }; }
    session.validation = { ...report, id, fingerprint, created: new Date().toISOString() };
    await atomic(path.join(sessions.folder(session.id), 'reports', id, 'report.json'), JSON.stringify(session.validation, null, 2));
    await sessions.save(session); await sessions.event(session, 'validation-completed', { reportId: id, status: report.status });
    status = report.status === 'pass' ? 'Checks passed for the recorded coverage. Review and Apply.' : 'Review protection results.';
  } else throw new Error('Unknown action.');
  return state();
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, { error: 'Unexpected host.' }, 403);
    const url = new URL(req.url, origin);
    if (url.pathname === '/bootstrap') {
      if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, { error: 'Forbidden' }, 403);
      return send(res, { token, last: await readJSON(path.join(dataDir, 'last.json'), null) });
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-pagecraft-token'] !== token || (req.headers.origin && req.headers.origin !== origin)) return send(res, { error: 'Editor session authentication required.' }, 403);
      if (req.method === 'GET' && url.pathname === '/api/state') return send(res, await state());
      if (req.method === 'GET' && url.pathname === '/api/history') return send(res, { events: session ? await sessions.history(session) : [] });
      if (req.method !== 'POST') return send(res, { error: 'Method not allowed.' }, 405);
      if (session && !['/api/connect', '/api/discover', '/api/demo'].includes(url.pathname) && req.headers['x-pagecraft-session'] !== session.id) return send(res, { error: 'The active page session changed in another tab. Reopen the page before continuing.' }, 409);
      const data = await body(req);
      const job = queue.then(async () => { busy = true; try { return await action(url.pathname, data); } finally { busy = false; } });
      queue = job.catch(() => {});
      try { return send(res, await job); } catch (e) { if (session) await sessions.event(session, 'action-failed', { action: url.pathname, message: e.message }); return send(res, { error: e.message }, 400); }
    }
    if (url.pathname.startsWith('/evidence/')) {
      // Read-only screenshots are local; source contents and state stay behind the API token.
      const pieces = url.pathname.split('/').filter(Boolean);
      if (!session || pieces[1] !== session.validation?.id || !/^\d+-(light|dark)-(before|after)\.png$/.test(pieces[2])) throw new Error('Unknown evidence.');
      const bytes = await fs.readFile(path.join(sessions.folder(session.id), 'reports', pieces[1], pieces[2]));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(bytes);
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = await safeFile(path.join(appRoot, 'public'), rel);
    const bytes = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' })[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src http://127.0.0.1:${port + 1}; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'` });
    res.end(bytes);
  } catch (e) { if (!res.headersSent) send(res, { error: e.message }, 404); else res.end(); }
});
await fs.mkdir(dataDir, { recursive: true });
await runtime.listen(port + 1, port + 2);
server.listen(port, '127.0.0.1', () => console.log(`Pagecraft ready at ${origin}\nHistory and checkpoints: ${dataDir}`));
function shutdown() { runtime.close(); server.close(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
