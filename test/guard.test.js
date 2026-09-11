import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { guard } from '../src/guard.js';

test('independent guard detects new overflow and collateral colors on ordinary uninstrumented pages', { timeout: 120000 }, async () => {
  let modified = false;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const candidate = req.url === '/candidate' && modified;
    res.end(`<html><body><h1 style="color:${candidate ? 'red' : 'black'}">Heading</h1><div style="width:${candidate ? '1800px' : '200px'}">Panel</div></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  try {
    const outputDir = await fs.mkdtemp(path.resolve('test-output/guard-'));
    const same = await guard({ baselineUrl: url + '/baseline', candidateUrl: url + '/candidate', outputDir, widths: [390], schemes: ['light'] });
    assert.equal(same.status, 'pass');
    modified = true;
    const broken = await guard({ baselineUrl: url + '/baseline', candidateUrl: url + '/candidate', outputDir, widths: [390], schemes: ['light'] });
    assert.equal(broken.status, 'fail');
    assert.ok(broken.failures.some(f => f.message.includes('horizontal overflow')));
    assert.ok(broken.failures.some(f => f.message.includes('appearance change')));
  } finally { server.close(); }
});
