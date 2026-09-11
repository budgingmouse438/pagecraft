import path from 'node:path';
import { guard } from './guard.js';
const args = process.argv.slice(2);
const get = name => args[args.indexOf(name) + 1];
if (!args.includes('--baseline') || !args.includes('--candidate')) {
  console.log('Usage: npm run check -- --baseline http://127.0.0.1:8000 --candidate http://127.0.0.1:8001 --out ./guard-report');
  process.exitCode = 2;
} else {
  try {
    const report = await guard({ baselineUrl: get('--baseline'), candidateUrl: get('--candidate'), outputDir: path.resolve(args.includes('--out') ? get('--out') : 'guard-report') });
    console.log(JSON.stringify(report, null, 2)); process.exitCode = report.status === 'pass' ? 0 : 1;
  } catch (error) { console.error(JSON.stringify({ status: 'inconclusive', message: error.message })); process.exitCode = 2; }
}
