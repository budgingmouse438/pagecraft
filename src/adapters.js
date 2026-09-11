import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as babelParse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as html from 'parse5';
import postcss from 'postcss';
import { hash, safeFile, inventory, exists } from './files.js';
const traverse = traverseModule.default || traverseModule;
const sourceExt = /\.(html?|jsx|tsx|js|ts)$/;
export const properties = ['color', 'background-color', 'width', 'height', 'max-width', 'min-width', 'padding', 'margin', 'gap', 'border-radius', 'font-size'];
const camel = prop => prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
export const parseJS = text => babelParse(text, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], errorRecovery: false });
const escapeAttr = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

export function nodesFor(file, text) {
  const nodes = [];
  if (/\.html?$/.test(file)) {
    const doc = html.parse(text, { sourceCodeLocationInfo: true });
    function walk(node) {
      const loc = node.sourceCodeLocation;
      if (node.tagName && loc?.startTag && !['html', 'head', 'body', 'script', 'style', 'meta', 'link', 'title'].includes(node.tagName)) {
        nodes.push({ id: hash(file + ':' + loc.startOffset).slice(0, 18), file, start: loc.startOffset,
          line: loc.startLine, tag: node.tagName, kind: 'html', node,
          label: (node.childNodes || []).filter(n => n.nodeName === '#text').map(n => n.value.trim()).join(' ').slice(0, 70) });
      }
      for (const child of node.childNodes || []) walk(child);
    }
    walk(doc);
  } else if (sourceExt.test(file)) {
    const ast = parseJS(text);
    traverse(ast, { JSXOpeningElement(p) {
      const n = p.node;
      if (n.name.type !== 'JSXIdentifier' || !/^[a-z]/.test(n.name.name)) return;
      nodes.push({ id: hash(file + ':' + n.start).slice(0, 18), file, start: n.start, line: n.loc.start.line,
        tag: n.name.name, kind: 'jsx', node: n,
        label: p.parent.children?.filter(c => c.type === 'JSXText').map(c => c.value.trim()).join(' ').slice(0, 70) || '' });
    } });
  }
  // Property edits preserve node order. Stable ordinals survive source-length changes
  // without coupling guard correspondence to line numbers or byte offsets.
  nodes.forEach((node, index) => node.id = hash(file + ':element:' + index).slice(0, 18));
  return nodes;
}
export function instrument(file, text) {
  const nodes = nodesFor(file, text);
  for (const item of [...nodes].sort((a, b) => b.start - a.start)) {
    const at = item.kind === 'html' ? item.start + 1 + item.tag.length : item.node.name.end;
    text = text.slice(0, at) + ` data-pagecraft-id="${item.id}"` + text.slice(at);
  }
  return { text, nodes: nodes.map(({ node, ...rest }) => rest) };
}

export function validateValue(property, value) {
  if (!properties.includes(property)) throw new Error('Unsupported property.');
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[;{}<>!\\]|url\s*\(|expression\s*\(/i.test(value)) throw new Error('Use a single CSS value without URLs, declarations, or !important.');
  const rule = postcss.parse(`x{${property}:${value}}`).first;
  if (rule.nodes.length !== 1 || rule.first.prop !== property) throw new Error('Invalid CSS value.');
  return value.trim();
}
const groups = {
  color: /^text-(?!xs$|sm$|base$|lg$|[2-9]?xl$|left$|right$|center$|justify$|wrap$|nowrap$|balance$|pretty$|ellipsis$|clip$)/,
  'background-color': /^bg-(?!clip-|origin-|cover$|contain$|center$|repeat|no-repeat|gradient|linear|radial|conic|size-|position-)/,
  width: /^w-/, height: /^h-/, 'max-width': /^max-w-/, 'min-width': /^min-w-/,
  padding: /^p(?:[xytrblse])?-/, margin: /^-?m(?:[xytrblse])?-/, gap: /^gap(?:-[xy])?-/, 'border-radius': /^rounded(?:-|$)/,
  'font-size': /^text-(?:xs|sm|base|lg|[2-9]?xl|\[length:.*\])$/,
};
function parts(token) {
  let depth = 0, split = -1;
  for (let i = 0; i < token.length; i++) { if (token[i] === '[') depth++; if (token[i] === ']') depth--; if (token[i] === ':' && !depth) split = i; }
  return [token.slice(0, split + 1), token.slice(split + 1)];
}
function classEdit(classes, prop, value, variant) {
  const prefix = variant ? variant.split(':').map(s => s + ':').join('') : '';
  const tokens = classes.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    const [condition, base] = parts(token);
    if (condition !== prefix) continue;
    if ((prop === 'color' || prop === 'font-size') && /^text-\[/.test(base) && !/^text-\[(?:color|length):/.test(base)) throw new Error('An ambiguous arbitrary text utility needs an explicit color/length annotation before editing.');
    if (prop === 'background-color' && /^bg-\[/.test(base)) throw new Error('An arbitrary background utility may contain an image or position. Resolve its meaning before editing.');
    if (base.startsWith('!') || base.endsWith('!')) throw new Error('Important utility classes need manual scope resolution before editing.');
  }
  const retained = tokens.filter(token => {
    const [condition, base] = parts(token);
    if (condition !== prefix) return true;
    if (prop === 'color' && /^text-\[length:/.test(base)) return true;
    return !groups[prop].test(base) && !base.startsWith('[' + prop + ':');
  });
  // Tailwind arbitrary-property utilities keep values explicit and preserve other variants.
  retained.push(prefix + '[' + prop + ':' + value.replaceAll(' ', '_') + ']');
  return retained.join(' ');
}

export function editSource(file, text, selection, property, value, options = {}) {
  value = validateValue(property, value);
  const target = nodesFor(file, text).find(n => n.id === selection);
  if (!target) throw new Error('The element moved in source. Reload the preview and select it again.');
  const { node } = target;
  const variant = options.variant || '';
  if (!['', 'sm', 'md', 'lg', 'xl', 'dark', 'hover', 'focus', 'dark:hover'].includes(variant)) throw new Error('Unsupported responsive/state condition.');
  if (target.kind === 'html') {
    if (variant) throw new Error('HTML inline styles currently support the base condition only.');
    const old = node.attrs.find(a => a.name === 'style')?.value || '';
    const parsed = postcss.parse(`x{${old}}`).first;
    parsed.walkDecls(property, d => d.remove());
    parsed.append({ prop: property, value });
    const style = parsed.nodes.map(n => n.toString()).join('; ') + ';';
    const loc = node.sourceCodeLocation.attrs?.style;
    const replacement = `style="${escapeAttr(style)}"`;
    if (loc) return text.slice(0, loc.startOffset) + replacement + text.slice(loc.endOffset);
    const at = node.sourceCodeLocation.startTag.endOffset - (text.slice(node.sourceCodeLocation.startTag.startOffset, node.sourceCodeLocation.startTag.endOffset).endsWith('/>') ? 2 : 1);
    return text.slice(0, at) + ' ' + replacement + text.slice(at);
  }
  const styleAttr = node.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === 'style');
  if (node.attributes.some(a => a.type === 'JSXSpreadAttribute')) throw new Error('Spread attributes can override this edit; this element is not safely editable yet.');
  if (options.tailwind && !styleAttr) {
    const attr = node.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === 'className');
    if (attr && attr.value?.type !== 'StringLiteral') throw new Error('Dynamic className expressions need a project adapter; no source was changed.');
    const classes = classEdit(attr?.value?.value || '', property, value, variant);
    if (attr) return text.slice(0, attr.start) + 'className=' + JSON.stringify(classes) + text.slice(attr.end);
    return text.slice(0, node.name.end) + ' className=' + JSON.stringify(classes) + text.slice(node.name.end);
  }
  if (variant) throw new Error('Conditional editing requires a static Tailwind className with no inline style.');
  const key = camel(property);
  if (!styleAttr) return text.slice(0, node.name.end) + ` style={{ ${key}: ${JSON.stringify(value)} }}` + text.slice(node.name.end);
  const expr = styleAttr.value?.expression;
  if (expr?.type !== 'ObjectExpression' || expr.properties.some(p => p.type !== 'ObjectProperty' || p.computed)) throw new Error('Dynamic or spread styles cannot be safely rewritten by this adapter.');
  const entry = expr.properties.find(p => (p.key.name || p.key.value) === key);
  if (entry) return text.slice(0, entry.value.start) + JSON.stringify(value) + text.slice(entry.value.end);
  const at = expr.end - 1;
  const prior = text.slice(expr.start + 1, at).trim();
  return text.slice(0, at) + (prior && !prior.endsWith(',') ? ', ' : ' ') + `${key}: ${JSON.stringify(value)} ` + text.slice(at);
}

export async function discover(root) {
  const files = await inventory(root);
  const pkg = files.includes('package.json') ? JSON.parse(await fs.readFile(await safeFile(root, 'package.json'), 'utf8')) : {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const kind = deps.next ? 'next' : deps.vite ? 'vite' : files.some(f => f.endsWith('.html')) ? 'html' : 'unsupported';
  const pages = kind === 'next'
    ? files.filter(f => /(?:^|\/)(?:page\.[jt]sx?|pages\/(?:index|[^/]+)\.[jt]sx?)$/.test(f) && !f.includes('/api/')).map(file => {
      const route = file.includes('/app/') || file.startsWith('app/') ? file.replace(/^(?:src\/)?app\//, '').replace(/(?:^|\/)page\.[jt]sx?$/, '').split('/').filter(s => !s.startsWith('(')).join('/') : file.replace(/^(?:src\/)?pages\//, '').replace(/\.[jt]sx?$/, '').replace(/index$/, '');
      return { file, route: '/' + route, dynamic: /\[/.test(route) };
    })
    : kind === 'html' ? files.filter(f => f.endsWith('.html')).map(file => ({ file, route: '/' + (file === 'index.html' ? '' : file) }))
    : kind === 'vite' ? [{ file: 'index.html', route: '/' }] : [];
  return { root, kind, tailwind: !!deps.tailwindcss, files, pages, scripts: pkg.scripts || {}, name: path.basename(root), warnings: [
    ...(!pkg.scripts?.test ? ['No existing behavioral test command. Behavior coverage is incomplete.'] : []),
    ...(kind === 'unsupported' ? ['No runnable adapter detected. Supported runtimes: static HTML, Next.js, and Vite.'] : []),
    ...(files.some(f => /\.(vue|svelte|astro)$/.test(f)) ? ['Vue/Svelte/Astro source rewriting is not implemented. Unmapped elements remain read-only.'] : []),
  ] };
}

export async function dependencies(root, page, project) {
  const included = new Set();
  const unresolved = [];
  const files = new Set(project.files);
  const metadata = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'next.config.ts', 'next.config.js', 'next.config.mjs', 'vite.config.ts', 'vite.config.js', 'postcss.config.mjs', 'postcss.config.js', 'tailwind.config.js', 'tailwind.config.ts', 'tsconfig.json', 'jsconfig.json'];
  async function visit(file) {
    if (included.has(file) || !files.has(file)) return;
    included.add(file);
    if (!/\.(?:[cm]?[jt]sx?|html?|css|json)$/.test(file)) return;
    const text = await fs.readFile(await safeFile(root, file), 'utf8');
    const refs = [...text.matchAll(/(?:from\s*|import\s*\(?|require\s*\(|@import\s*|url\(\s*|(?:src|href)\s*=\s*)["']([^"']+)["']/g)].map(m => m[1]);
    for (const ref of refs) {
      if (/^(https?:|data:|#|mailto:|tel:)/.test(ref)) continue;
      if (!ref.startsWith('.') && !ref.startsWith('/') && !ref.startsWith('@/')) continue;
      const raw = ref.split(/[?#]/)[0];
      const base = raw.startsWith('@/') ? 'src/' + raw.slice(2) : raw.startsWith('/') ? (project.kind === 'html' ? raw.slice(1) : 'public/' + raw.slice(1)) : path.posix.normalize(path.posix.join(path.posix.dirname(file), raw));
      const found = [base, ...['.tsx','.ts','.jsx','.js','.css','.json','/index.tsx','/index.ts','/index.jsx','/index.js'].map(e => base + e)].find(f => files.has(f));
      if (found) await visit(found); else unresolved.push(`${file}: ${ref}`);
    }
  }
  await visit(page);
  // Shared layouts, CSS, runtime imports, and public assets are conservatively covered.
  // This is a dependency superset rather than a falsely narrow graph.
  for (const file of project.files) if (/^(src|app|pages|components|styles|public)\//.test(file) || /\.(css|jsx|tsx)$/.test(file) || metadata.includes(file)) await visit(file);
  return { files: [...included].sort(), unresolved: [...new Set(unresolved)], policy: 'Page imports plus a conservative shared-source/assets superset; no secrets or dependency trees.' };
}
