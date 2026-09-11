import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { hash, copyProject, exists, within, safeFile } from './files.js';
import { instrument } from './adapters.js';
import { start, stop, command } from './processes.js';
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };

export class Runtime {
  constructor(dataDir, uiOrigin, channel, onStatus = () => {}) {
    Object.assign(this, { dataDir, uiOrigin, channel, onStatus });
    this.children = {}; this.servers = []; this.nodes = {}; this.folders = {}; this.output = '';
  }
  async listen(candidatePort, baselinePort) {
    this.ports = { candidate: candidatePort, baseline: baselinePort };
    for (const mode of ['candidate', 'baseline']) {
      const server = http.createServer((req, res) => this.serve(mode, req, res).catch(e => { if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(e.message); }));
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(this.ports[mode], '127.0.0.1', resolve); });
      this.servers.push(server);
    }
  }
  url(mode = 'candidate', route = '/') { return `http://127.0.0.1:${this.ports[mode]}${route}`; }
  async prepare(project, session, { install = false } = {}) {
    this.project = project; this.session = session;
    const base = path.join(this.dataDir, 'runtime', hash(project.root).slice(0, 16));
    const changedProject = this.base !== base;
    if (changedProject) { for (const child of Object.values(this.children)) stop(child); this.children = {}; }
    this.base = base;
    const deps = path.join(base, 'dependencies');
    if (project.kind !== 'html') {
      await fs.mkdir(deps, { recursive: true });
      const dependencyKey = hash(await fs.readFile(await safeFile(project.root, project.files.includes('package-lock.json') ? 'package-lock.json' : 'package.json')));
      const storedKeyPath = path.join(deps, 'pagecraft-dependency-key');
      const storedKey = await exists(storedKeyPath) ? await fs.readFile(storedKeyPath, 'utf8') : null;
      if (storedKey && storedKey !== dependencyKey) throw new Error('The dependency manifest changed. Restart with a fresh PAGECRAFT_DATA directory to prepare the new environment; cached dependencies will not be silently reused.');
      for (const file of ['package.json', 'package-lock.json']) if (project.files.includes(file)) await fs.copyFile(await safeFile(project.root, file), path.join(deps, file));
      if (!(await exists(path.join(deps, 'node_modules')))) {
        if (!install) throw new Error('Project dependencies need preparation. Choose Prepare dependencies to install them in the editor’s isolated workspace.');
        this.onStatus('Installing project dependencies into an isolated workspace…');
        const result = await command('npm', [project.files.includes('package-lock.json') ? 'ci' : 'install', '--no-audit', '--no-fund'], deps, { timeout: 300000, onOutput: s => this.output = (this.output + s).slice(-12000) });
        if (result.code !== 0) throw new Error('Dependency preparation failed: ' + result.output.slice(-2500));
      }
      await fs.writeFile(storedKeyPath, dependencyKey);
    }
    for (const mode of ['candidate', 'baseline']) {
      const dir = path.join(base, mode);
      this.folders[mode] = dir;
      await copyProject(project.root, dir, project.files);
      if (project.kind !== 'html' && !(await exists(path.join(dir, 'node_modules')))) await fs.symlink(path.join(deps, 'node_modules'), path.join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await this.materialize(mode);
      if (project.kind !== 'html' && !this.children[mode]) {
        const port = this.ports[mode] + 100;
        const script = project.kind === 'next' ? path.join(deps, 'node_modules/next/dist/bin/next') : path.join(deps, 'node_modules/vite/bin/vite.js');
        const args = project.kind === 'next' ? [script, 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)] : [script, '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
        this.children[mode] = start(process.execPath, args, dir, s => { this.output = (this.output + s).slice(-20000); });
      }
    }
    if (project.kind !== 'html') {
      this.onStatus('Starting isolated project previews…');
      const until = Date.now() + 150000;
      for (const mode of ['candidate', 'baseline']) {
        let ready = false;
        while (Date.now() < until) {
          try { const response = await fetch(`http://127.0.0.1:${this.ports[mode] + 100}${session.route}`, { signal: AbortSignal.timeout(10000) }); if (response.ok) { ready = true; break; } } catch {}
          await new Promise(resolve => setTimeout(resolve, 700));
        }
        if (!ready) throw new Error('Preview did not start. ' + this.output.slice(-4000));
      }
    }
    this.ready = true;
    this.onStatus('Ready');
  }
  async materialize(mode = 'candidate') {
    this.nodes[mode] = [];
    for (const file of this.project.files) {
      if (!/\.(html?|[jt]sx?)$/.test(file) || /(?:config|\.d)\.[jt]s$/.test(file)) continue;
      const raw = mode === 'candidate' && this.session.staged[file] ? this.session.staged[file].after : await fs.readFile(await safeFile(this.project.root, file), 'utf8');
      let result;
      try { result = instrument(file, raw); } catch (error) { throw new Error(`Cannot parse ${file}: ${error.message}`); }
      await fs.writeFile(within(this.folders[mode], file), result.text);
      this.nodes[mode].push(...result.nodes);
    }
  }
  async refresh(session) {
    this.session = session;
    if (!this.ready) return;
    await this.materialize('candidate');
    await this.materialize('baseline');
  }
  async serve(mode, req, res) {
    if (req.headers.host !== `127.0.0.1:${this.ports[mode]}`) { res.writeHead(403); return res.end('Unexpected host'); }
    const url = new URL(req.url, this.url(mode));
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { 'Content-Type': 'text/plain' }); return res.end('Preview proxy currently supports read-only requests. Backend form submissions require a project integration.'); }
    if (url.pathname === '/__pagecraft/bridge.js') {
      const bridge = await fs.readFile(new URL('../public/bridge.js', import.meta.url), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      return res.end('window.__PAGECRAFT=' + JSON.stringify({ origin: this.uiOrigin, channel: this.channel, mode }) + ';\n' + bridge);
    }
    if (!this.ready) throw new Error('Connect a project and prepare the preview first.');
    let bytes, contentType, status = 200;
    if (this.project.kind === 'html') {
      const rel = decodeURIComponent(url.pathname).replace(/^\//, '') || 'index.html';
      const file = await safeFile(this.folders[mode], rel);
      bytes = await fs.readFile(file); contentType = types[path.extname(file)] || 'application/octet-stream';
    } else {
      const response = await fetch(`http://127.0.0.1:${this.ports[mode] + 100}${url.pathname}${url.search}`, { signal: AbortSignal.timeout(90000), redirect: 'manual' });
      status = response.status; bytes = Buffer.from(await response.arrayBuffer()); contentType = response.headers.get('content-type') || 'application/octet-stream';
      const location = response.headers.get('location'); if (location) res.setHeader('Location', location);
    }
    if (contentType.includes('text/html')) {
      const script = '<script src="/__pagecraft/bridge.js" defer></script>';
      bytes = Buffer.from(bytes.toString().replace(/<\/body>/i, script + '</body>'));
    }
    res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(bytes);
  }
  async checks() {
    const results = [];
    // A dedicated clean candidate avoids .next build/dev races and excludes instrumentation.
    const folder = path.join(this.base, 'checks');
    await copyProject(this.project.root, folder, this.project.files);
    if (this.project.kind !== 'html' && !(await exists(path.join(folder, 'node_modules')))) await fs.symlink(path.join(this.base, 'dependencies/node_modules'), path.join(folder, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const [file, patch] of Object.entries(this.session.staged)) await fs.writeFile(within(folder, file), patch.after);
    for (const name of ['lint', 'test', 'build']) {
      if (!this.project.scripts[name]) { results.push({ name, status: 'unavailable', message: `No ${name} script in this project.` }); continue; }
      this.onStatus(`Running project ${name}…`);
      const run = await command('npm', ['run', name], folder, { timeout: 180000 });
      results.push({ name, status: run.code === 0 ? 'pass' : 'fail', message: run.output.slice(-5000) });
    }
    return results;
  }
  close() { for (const child of Object.values(this.children)) stop(child); for (const server of this.servers) server.close(); }
}
