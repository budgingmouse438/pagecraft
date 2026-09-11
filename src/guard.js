import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

export async function browserLaunch() {
  const errors = [];
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { return await chromium.launch({ ...(channel ? { channel } : {}), headless: true }); }
    catch (e) { errors.push(e.message.split('\n')[0]); }
  }
  throw new Error('Install Edge, Chrome, or run npx playwright install chromium. ' + errors.join('; '));
}
async function capture(browser, url, width, scheme, output, intents = []) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: scheme, reducedMotion: 'reduce' });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
    if (!response?.ok()) throw new Error('Page returned ' + response?.status());
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: output, fullPage: true, animations: 'disabled', timeout: 15000 });
    const data = await page.evaluate(() => {
      // Independent CLI runs can compare ordinary pages without editor instrumentation.
      const key = el => { if (el.hasAttribute('data-pagecraft-id')) return el.getAttribute('data-pagecraft-id'); const parts = []; let n = el; while (n && n !== document.body) { parts.unshift(n.tagName + ':' + [...n.parentElement.children].indexOf(n)); n = n.parentElement; } return parts.join('/'); };
      const elements = [...document.querySelectorAll('body *')].filter(el => !['SCRIPT','STYLE','LINK','META','NEXTJS-PORTAL'].includes(el.tagName) && !el.id.startsWith('__pagecraft')).map(el => {
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        return { id: key(el), tag: el.tagName, text: (el.textContent || '').trim().slice(0, 80),
          x: r.x, y: r.y, width: r.width, height: r.height, color: s.color, background: s.backgroundColor, fontSize: s.fontSize,
          overflow: (el.scrollWidth > el.clientWidth + 2 && ['hidden', 'clip'].includes(s.overflowX)) || (el.scrollHeight > el.clientHeight + 2 && ['hidden', 'clip'].includes(s.overflowY)),
          properties: Object.fromEntries(['color','background-color','width','height','max-width','min-width','padding','margin','gap','border-radius','font-size'].map(p => [p, s.getPropertyValue(p)])),
          ancestors: [...function* () { let p = el.parentElement; while (p && p !== document.body) { yield key(p); p = p.parentElement; } }()] };
      });
      return { elements, horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 2 };
    });
    const intentFailures = [];
    // Verify the final intent per source/property/condition, not obsolete intermediate edits.
    const final = [...new Map(intents.map(i => [i.id + ':' + i.property + ':' + i.variant, i])).values()];
    for (const intent of final) {
      const variant = intent.variant || '';
      const dark = variant.includes('dark');
      const min = ({ sm: 640, md: 768, lg: 1024, xl: 1280 })[variant];
      // Base checks use the smallest light viewport; variant checks use explicit scenarios.
      if (dark ? scheme !== 'dark' : scheme !== 'light') continue;
      if (min ? width < min : width !== 390) continue;
      const locator = page.locator(`[data-pagecraft-id="${intent.id}"]`);
      if (!(await locator.count())) continue;
      if (variant.includes('hover')) await locator.first().hover();
      if (variant === 'focus') await locator.first().focus();
      const checks = await locator.evaluateAll((elements, edit) => elements.map(el => {
        if (!CSS.supports(edit.property, edit.value)) return 'Invalid CSS value';
        const actual = getComputedStyle(el).getPropertyValue(edit.property);
        const prior = el.getAttribute('style');
        el.style.setProperty(edit.property, edit.value, 'important');
        const expected = getComputedStyle(el).getPropertyValue(edit.property);
        if (prior === null) el.removeAttribute('style'); else el.setAttribute('style', prior);
        return actual === expected ? null : `${edit.property}: expected ${expected}, rendered ${actual}`;
      }), intent);
      intentFailures.push(...checks.filter(Boolean));
    }
    return { ...data, errors, intentFailures };
  } finally { await context.close(); }
}
export async function guard({ baselineUrl, candidateUrl, outputDir, intents = [], widths = [390, 768, 1440], schemes = ['light', 'dark'] }) {
  await fs.mkdir(outputDir, { recursive: true });
  const browser = await browserLaunch();
  const scenarios = [], failures = [], warnings = [];
  const targetIds = new Set(intents.map(i => i.id));
  try {
    for (const width of widths) for (const scheme of schemes) {
      const name = `${width}-${scheme}`;
      const base = await capture(browser, baselineUrl, width, scheme, path.join(outputDir, name + '-before.png'));
      const candidate = await capture(browser, candidateUrl, width, scheme, path.join(outputDir, name + '-after.png'), intents);
      const issues = candidate.intentFailures.map(f => 'Source does not reproduce the requested edit: ' + f);
      if (candidate.horizontalOverflow && !base.horizontalOverflow) issues.push('New page-wide horizontal overflow.');
      for (const error of candidate.errors) if (!base.errors.includes(error)) issues.push('New runtime error: ' + error);
      const occurrence = new Map();
      for (const element of candidate.elements) {
        const idx = occurrence.get(element.id) || 0; occurrence.set(element.id, idx + 1);
        const old = base.elements.filter(e => e.id === element.id)[idx];
        if (!old) { warnings.push(`${name}: Element correspondence changed (${element.id}).`); continue; }
        if (element.overflow && !old.overflow) issues.push(`New clipped content: ${element.text || element.tag}.`);
        if (old.width > 0 && old.height > 0 && (!element.width || !element.height)) issues.push(`An element became invisible: ${element.text || element.tag}.`);
        const related = targetIds.has(element.id) || element.ancestors.some(id => targetIds.has(id));
        if (!related && (old.color !== element.color || old.background !== element.background || old.fontSize !== element.fontSize)) issues.push(`Unintended appearance change: ${element.text || element.tag}.`);
        if (!related && (Math.abs(old.width - element.width) > 2 || Math.abs(old.height - element.height) > 2)) warnings.push(`${name}: Neighbor dimensions changed: ${element.text || element.tag}. Review the images.`);
      }
      for (const id of targetIds) if (!candidate.elements.some(e => e.id === id)) issues.push('An edited target is missing from the candidate.');
      for (const old of base.elements) if (!candidate.elements.some(e => e.id === old.id) && old.width > 0 && old.height > 0) issues.push(`An existing element disappeared: ${old.text || old.tag}.`);
      failures.push(...issues.map(message => ({ scenario: name, message })));
      scenarios.push({ name, width, scheme, status: issues.length ? 'fail' : 'pass', issues, before: name + '-before.png', after: name + '-after.png', baselineOverflow: base.horizontalOverflow });
    }
  } finally { await browser.close(); }
  const report = { status: failures.length ? 'fail' : 'pass', created: new Date().toISOString(), scenarios, failures,
    warnings: [...new Set(warnings)], coverage: { widths, schemes, routes: [new URL(candidateUrl).pathname], checks: ['New horizontal overflow', 'New clipped content', 'New runtime errors', 'Missing edited targets', 'Unintended color and typography changes'], limitations: ['Screenshots are evidence for manual review, not pixel-diff assertions.', 'Overlap, keyboard behavior, complex dynamic content, and all interaction states require project tests.', 'Responsive checks cover only the recorded widths and routes.'] } };
  await fs.writeFile(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}
