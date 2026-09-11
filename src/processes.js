import { spawn } from 'node:child_process';
export function command(command, args, cwd, { timeout = 180000, onOutput = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    // npm's cmd wrapper must be launched through cmd on Windows; arguments are fixed by the application.
    const windowsNpm = process.platform === 'win32' && command === 'npm';
    const child = spawn(windowsNpm ? 'cmd.exe' : command, windowsNpm ? ['/d', '/s', '/c', 'npm ' + args.join(' ')] : args,
      { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    let output = '';
    const collect = bytes => { const chunk = bytes.toString(); output = (output + chunk).slice(-24000); onOutput(chunk); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timer = setTimeout(() => { stop(child); reject(new Error('Command timed out: ' + output.slice(-3000))); }, timeout);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', code => { clearTimeout(timer); resolve({ code, output }); });
  });
}
export function start(command, args, cwd, onOutput) {
  const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  child.stdout.on('data', x => onOutput(x.toString())); child.stderr.on('data', x => onOutput(x.toString()));
  child.on('error', error => onOutput(error.message));
  return child;
}
export function stop(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  else child.kill('SIGTERM');
}
