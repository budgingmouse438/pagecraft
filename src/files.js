import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export const slash = value => value.split(path.sep).join('/');
export async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }
export function within(root, relative) {
  const resolved = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path must name a file inside the connected project.');
  return resolved;
}
export async function safeFile(root, relative) {
  const file = within(root, relative);
  const realRoot = await fs.realpath(root);
  const real = await fs.realpath(file);
  within(realRoot, path.relative(realRoot, real));
  if (!(await fs.stat(real)).isFile()) throw new Error('Expected a regular source file.');
  return file;
}
export async function atomic(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, file);
}
export async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
const excluded = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.pagecraft', '.turbo', '.vercel']);
export async function inventory(root, dir = '') {
  const out = [];
  for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
    if (excluded.has(entry.name) || entry.name.startsWith('.env') || /\.(pem|key|pfx)$/i.test(entry.name)) continue;
    const rel = slash(path.join(dir, entry.name));
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) out.push(...await inventory(root, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}
export async function copyProject(root, destination, files) {
  await fs.mkdir(destination, { recursive: true });
  for (const rel of files) {
    await fs.mkdir(path.dirname(within(destination, rel)), { recursive: true });
    await fs.copyFile(await safeFile(root, rel), within(destination, rel));
  }
}
export async function manifest(root, files) {
  const result = {};
  for (const rel of files) result[rel] = hash(await fs.readFile(await safeFile(root, rel)));
  return result;
}
