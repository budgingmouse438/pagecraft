import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { nodesFor, editSource, instrument, discover, dependencies } from '../src/adapters.js';
import { Sessions } from '../src/sessions.js';
import { hash, safeFile } from '../src/files.js';

const baseDir = path.resolve('test-output');
await fs.mkdir(baseDir, { recursive: true });
async function fixture() {
  const root = await fs.mkdtemp(path.join(baseDir, 'project-'));
  await fs.writeFile(path.join(root, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Hello</h1><p>Neighbor</p></body></html>');
  await fs.writeFile(path.join(root, 'style.css'), 'h1{color:black}');
  const store = new Sessions(await fs.mkdtemp(path.join(baseDir, 'data-')));
  const project = await discover(root); const session = await store.open(root, 'index.html');
  return { root, store, project, session };
}
test('HTML edits preserve unrelated source and stable element correspondence', () => {
  const source = '<main><h1 class="title">Hello</h1><p>Untouched</p></main>';
  const nodes = nodesFor('index.html', source);
  const result = editSource('index.html', source, nodes[1].id, 'color', '#123456');
  assert.match(result, /style="color: #123456;"/);
  assert.ok(result.endsWith('<p>Untouched</p></main>'));
  assert.deepEqual(nodesFor('index.html', result).map(n => n.id), nodes.map(n => n.id));
  assert.ok(!result.includes('data-pagecraft'));
});
test('TSX Tailwind edit preserves responsive, dark, and unrelated classes', () => {
  const source = 'export default function Home(){ return <main className="w-full max-w-3xl dark:bg-black"><a className="w-full md:w-[158px] text-black dark:text-white">Link</a></main> }';
  const id = nodesFor('page.tsx', source)[1].id;
  const edited = editSource('page.tsx', source, id, 'width', '220px', { tailwind: true, variant: 'md' });
  assert.ok(edited.includes('w-full md:[width:220px]') || edited.includes('w-full text-black dark:text-white md:[width:220px]'));
  assert.ok(!edited.includes('md:w-[158px]')); assert.ok(edited.includes('dark:text-white'));
  assert.ok(edited.includes('max-w-3xl'));
});
test('dynamic styles, dynamic classes, and spread attributes fail without mutation', () => {
  for (const source of ['const el=<div style={getStyle()}/>;', 'const el=<div className={classes}/>;', 'const el=<div {...props}/>;']) {
    const id = nodesFor('page.tsx', source)[0].id;
    assert.throws(() => editSource('page.tsx', source, id, 'width', '200px', { tailwind: true }));
  }
});
test('JSX literal inline styles retain unrelated entries and comments', () => {
  const source = 'const e=<div style={{color:"red", /* keep */ padding: 2}} />;';
  const id = nodesFor('x.jsx', source)[0].id;
  const result = editSource('x.jsx', source, id, 'color', 'blue');
  assert.equal(result, 'const e=<div style={{color:"blue", /* keep */ padding: 2}} />;');
});
test('unsafe CSS values and path traversal are rejected', async () => {
  const source = '<h1>Hello</h1>', id = nodesFor('index.html', source)[0].id;
  for (const value of ['red;color:green', 'url(https://example.com)', 'red!important', '</h1>']) assert.throws(() => editSource('index.html', source, id, 'color', value));
  const f = await fixture(); await assert.rejects(safeFile(f.root, '../outside.txt'));
});
test('checkpoint includes linked CSS, logs persist, and reopening resumes until explicit New Session', async () => {
  const { root, store, session } = await fixture();
  assert.ok(session.checkpoint.files['style.css']);
  const reopened = await new Sessions(store.dataDir).open(root, 'index.html');
  assert.equal(reopened.id, session.id); assert.equal(reopened.checkpoint.id, session.checkpoint.id);
  assert.ok((await store.history(session)).some(e => e.type === 'session-resumed'));
  const next = await store.open(root, 'index.html', true);
  assert.notEqual(next.id, session.id); assert.equal(next.previousSession, session.id);
});
test('preview leaves source unchanged, Apply requires current validation, Undo preserves unrelated files', async () => {
  const { root, store, session, project } = await fixture();
  const original = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  const id = nodesFor('index.html', original)[0].id;
  await store.stage(session, { file: 'index.html', id, property: 'color', value: '#123456', occurrences: 1 }, project);
  assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), original);
  await assert.rejects(store.apply(session), /checks/);
  session.validation = { status: 'pass', fingerprint: await store.fingerprint(session) };
  await store.apply(session);
  assert.match(await fs.readFile(path.join(root, 'index.html'), 'utf8'), /#123456/);
  await fs.writeFile(path.join(root, 'manual.txt'), 'keep me');
  await store.undo(session);
  assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), original);
  assert.equal(await fs.readFile(path.join(root, 'manual.txt'), 'utf8'), 'keep me');
  assert.ok((await store.history(session)).some(e => e.type === 'apply-completed'));
});
test('external edits invalidate approval; discard and New Session retain the external state', async () => {
  const { root, store, session, project } = await fixture();
  const original = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  await store.stage(session, { file: 'index.html', id: nodesFor('index.html', original)[0].id, property: 'color', value: 'blue' }, project);
  session.validation = { status: 'pass', fingerprint: await store.fingerprint(session) };
  await fs.writeFile(path.join(root, 'style.css'), 'h1{color:purple}');
  await assert.rejects(store.apply(session), /checks/);
  await assert.rejects(store.open(root, 'index.html', true), /Apply or Discard/);
  await store.discard(session);
  const next = await store.open(root, 'index.html', true);
  assert.equal(next.checkpoint.files['style.css'], hash('h1{color:purple}'));
});
test('checkpoint restoration returns applied text and blocks external source changes', async () => {
  const { root, store, session, project } = await fixture();
  const original = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  await store.stage(session, { file: 'index.html', id: nodesFor('index.html', original)[0].id, property: 'color', value: 'blue' }, project);
  session.validation = { status: 'pass', fingerprint: await store.fingerprint(session) };
  await store.apply(session); await store.restore(session, session.checkpoint.id);
  assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), original);
  await fs.writeFile(path.join(root, 'style.css'), 'p{color:red}');
  await assert.rejects(store.restore(session, session.checkpoint.id), /external changes/);
});
test('interrupted multi-file recovery refuses to overwrite later manual edits', async () => {
  const { root, store, session } = await fixture();
  const before = await fs.readFile(path.join(root, 'index.html'), 'utf8'), after = before.replace('Hello', 'Changed');
  session.recovery = { id: 'transaction', changes: { 'index.html': { before, after } } };
  await fs.writeFile(path.join(root, 'index.html'), 'manual edit');
  await assert.rejects(store.recover(session), /Recovery conflict/);
  await fs.writeFile(path.join(root, 'index.html'), after); await store.recover(session);
  assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), before);
});
