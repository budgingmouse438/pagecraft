const $ = selector => document.querySelector(selector);
let token, state, selected, width = 1440, inspect = true, pending = false, discovered;
const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function toast(message) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => $('#toast').hidden = true, 9000); }
async function api(url, data) {
  const response = await fetch(url, { method: data === undefined ? 'GET' : 'POST', headers: { 'x-pagecraft-token': token, 'x-pagecraft-session': state?.session?.id || '', 'Content-Type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Request failed.'); return result;
}
async function act(name, data = {}, reload = true) {
  if (pending) return;
  pending = true; document.body.classList.add('busy');
  try { const result = await api('/api/' + name, data); if (result.session !== undefined) { state = result; render(); if (reload) refreshFrame(); } return result; }
  catch (error) { toast(error.message); throw error; }
  finally { pending = false; document.body.classList.remove('busy'); }
}
function confirmAction(title, message, detail = '', label = 'Continue') {
  $('#confirm-title').textContent = title; $('#confirm-message').textContent = message; $('#confirm-detail').textContent = detail; $('#confirm-yes').textContent = label; $('#confirm-dialog').showModal();
  return new Promise(resolve => {
    const close = result => { $('#confirm-dialog').close(); resolve(result); };
    $('#confirm-yes').onclick = () => close(true); $('#confirm-cancel').onclick = () => close(false);
    $('#confirm-dialog').oncancel = () => resolve(false);
  });
}
function render() {
  const s = state.session, p = state.project;
  $('#project-label').textContent = p ? `${p.name} / ${s?.page || ''}` : 'No project connected';
  $('#status').textContent = state.status;
  $('#prepare').hidden = !s || state.ready;
  $('#recover').hidden = !s?.recovery;
  $('#project-warnings').textContent = [...(p?.warnings || []), ...(s?.conflicts?.length ? ['External source changes: ' + s.conflicts.join(', ')] : [])].join(' ');
  $('#page-select').disabled = !p;
  if (p) { $('#page-select').innerHTML = p.pages.map(page => `<option value="${escape(page.file)}" ${page.file === s?.page ? 'selected' : ''} ${page.dynamic ? 'disabled' : ''}>${escape(page.route)}</option>`).join(''); }
  $('#open-page').disabled = !p;
  $('#session-short').textContent = s ? s.id.slice(0, 8) : '—';
  $('#session-date').textContent = s ? 'Started ' + new Date(s.created).toLocaleString() + '. Reopening resumes this session.' : 'Your session stays open until you choose New Session.';
  $('#checkpoint-label').textContent = s ? `${Object.keys(s.checkpoint.files).length} source and dependency files saved at session start.` : 'Created before your first edit.';
  for (const id of ['new-session', 'restore', 'export']) $('#' + id).disabled = !s;
  $('#inspect').disabled = !state.ready; $('#reload').disabled = !state.ready;
  const patches = Object.entries(s?.staged || {}); const count = patches.reduce((n, [, p]) => n + p.intents.length, 0);
  $('#pending-count').textContent = `${count} pending ${count === 1 ? 'change' : 'changes'}`;
  $('#discard').disabled = !count; $('#validate').disabled = !count || !state.ready;
  $('#apply').disabled = !count || s?.validation?.status !== 'pass' || s.conflicts.length > 0;
  $('#undo').disabled = !s?.undoAvailable || count > 0;
  if (s) $('#history').innerHTML = [...s.history].reverse().map(event => `<li>${escape(event.type.replaceAll('-', ' '))}${event.property ? ' · ' + escape(event.property + ': ' + event.value) : ''}<time>${escape(event.time ? new Date(event.time).toLocaleTimeString() : '')}</time></li>`).join('');
  $('#changes').innerHTML = patches.length ? patches.map(([file, patch]) => {
    const before = patch.before.split('\n'), after = patch.after.split('\n');
    let start = 0; while (start < before.length && before[start] === after[start]) start++;
    let a = before.length - 1, b = after.length - 1; while (a > start && b > start && before[a] === after[b]) { a--; b--; }
    return `<details open class="diff-file"><summary>${escape(file)} · ${patch.intents.length} edit(s)</summary><pre><span class="removed">${escape(before.slice(start, a + 1).map(l => '− ' + l).join('\n'))}</span>\n<span class="added">${escape(after.slice(start, b + 1).map(l => '+ ' + l).join('\n'))}</span></pre></details>`;
  }).join('') : '<p class="muted">No pending source changes. Select an element in the preview to start.</p>';
  renderChecks(s?.validation);
  $('#empty').hidden = state.ready; $('#frame-wrap').hidden = !state.ready;
  if (selected) { const node = state.nodes.find(n => n.id === selected.id); if (!node) clearSelection(); else selected.source = node; }
}
function renderChecks(report) {
  if (!report) { $('#protection').innerHTML = '<p class="muted">Run checks on your staged source. The report covers three widths, light/dark mode, runtime errors, clipping, and unintended appearance changes. Existing project scripts also run.</p>'; return; }
  $('#protection').innerHTML = `<div class="check-summary"><span class="badge ${escape(report.status)}">${escape(report.status.toUpperCase())}</span><span>Checks apply to this exact source candidate.</span></div><div class="scenario-list">${(report.scenarios || []).map(s => `<div class="scenario">${escape(s.name)} · ${escape(s.status)}<br><a href="/evidence/${report.id}/${s.before}" target="_blank" rel="noopener">Before</a><a href="/evidence/${report.id}/${s.after}" target="_blank" rel="noopener">After</a></div>`).join('')}</div>${(report.failures || []).map(f => `<p class="error">${escape(f.scenario)}: ${escape(f.message)}</p>`).join('')}${(report.warnings || []).map(w => `<p class="warning">${escape(w)}</p>`).join('')}${(report.projectChecks || []).map(c => `<details><summary>${escape(c.name)} · ${escape(c.status)}</summary><pre>${escape(c.message)}</pre></details>`).join('')}<p class="help">${escape(report.coverage?.limitations?.join(' ') || 'Checks were incomplete. Apply is blocked.')}</p>`;
}
function scaleFrame() {
  const available = $('#canvas').clientWidth - 56;
  const scale = Math.min(1, available / width);
  $('#preview').style.width = width + 'px'; $('#preview').style.height = '900px';
  $('#frame-wrap').style.width = width + 'px'; $('#frame-wrap').style.height = '900px';
  $('#frame-wrap').style.zoom = scale;
  $('#dimensions').textContent = `${width} × 900 · ${Math.round(scale * 100)}%`;
}
function refreshFrame() { if (state?.previewUrl) { $('#preview').src = state.previewUrl + (state.previewUrl.includes('?') ? '&' : '?') + '__pagecraft=' + Date.now(); scaleFrame(); } }
function clearSelection() { selected = null; $('#editor-form').hidden = true; $('#selection-empty').hidden = false; }
function selectElement(data) {
  const source = state.nodes.find(n => n.id === data.id);
  if (!source) return toast('This element cannot be mapped to editable source yet.');
  selected = { ...data, source }; $('#selection-empty').hidden = true; $('#editor-form').hidden = false;
  $('#element-tag').textContent = '<' + data.tag + '>'; $('#element-label').textContent = data.label;
  $('#source-location').textContent = `${source.file}:${source.line}`;
  $('#shared').hidden = data.occurrences < 2; $('#scope').value = ''; $('#variant').disabled = !state.project.tailwind;
  propertyValue(); api('/api/event', { type: 'element-selected', details: source.file + ':' + data.id }).catch(() => {});
}
function propertyValue() { if (!selected) return; const prop = $('#property').value; $('#value').value = selected.styles[prop] || ''; $('#computed').textContent = 'Rendered value: ' + (selected.styles[prop] || 'not set'); $('#color').hidden = !prop.includes('color'); }
addEventListener('message', event => {
  if (!state || event.origin !== state.previewOrigin || event.source !== $('#preview').contentWindow || event.data?.channel !== state.channel) return;
  if (event.data.type === 'selected') selectElement(event.data);
  if (event.data.type === 'unmapped') toast('This element has no supported authored-source mapping.');
  if (event.data.type === 'ready') {
    $('#preview').contentWindow.postMessage({ channel: state.channel, type: 'inspect-mode', enabled: inspect }, state.previewOrigin);
    if (selected) $('#preview').contentWindow.postMessage({ channel: state.channel, type: 'select', id: selected.id }, state.previewOrigin);
  }
});
function showConnect() { $('#connect-dialog').showModal(); $('#folder').focus(); }
$('#connect-button').onclick = showConnect; $('#empty-connect').onclick = showConnect;
$('#close-connect').onclick = () => $('#connect-dialog').close();
$('#connect-form').onsubmit = async e => {
  e.preventDefault(); $('#connect-error').textContent = ''; $('#discover').disabled = true;
  try { const result = await api('/api/discover', { root: $('#folder').value }); discovered = result.project; $('#discovered').hidden = false; $('#discovered-page').innerHTML = discovered.pages.map(p => `<option value="${escape(p.file)}" ${p.dynamic ? 'disabled' : ''}>${escape(p.route)} · ${escape(p.file)}</option>`).join(''); $('#discovery-notes').textContent = [discovered.kind + ' adapter', ...discovered.warnings].join('. '); $('#connect-submit').disabled = !discovered.pages.length; }
  catch (error) { $('#connect-error').textContent = error.message; } finally { $('#discover').disabled = false; }
};
$('#connect-submit').onclick = async () => {
  try { $('#connect-dialog').close(); clearSelection(); await act('connect', { root: discovered.root, page: $('#discovered-page').value }); }
  catch { showConnect(); }
};
$('#demo').onclick = async () => { const result = await api('/api/demo', {}); discovered = result.project; clearSelection(); await act('connect', { root: discovered.root, page: 'index.html' }).catch(() => {}); };
$('#open-page').onclick = () => { clearSelection(); act('connect', { root: state.project.root, page: $('#page-select').value }).catch(() => {}); };
$('#prepare').onclick = async () => { if (await confirmAction('Prepare project preview?', 'This installs the project’s dependencies and runs its development server in an isolated copy. Original project files stay unchanged.', state.project.root, 'Prepare')) await act('prepare').catch(() => {}); };
$('#new-session').onclick = async () => { if (await confirmAction('Start a new session?', 'Your existing history and checkpoint remain stored. A new checkpoint will capture the current page and its dependencies. Apply or Discard pending edits first.', '', 'New Session')) { clearSelection(); await act('new-session').catch(() => {}); } };
$('#editor-form').onsubmit = async e => {
  e.preventDefault(); if (!selected) return;
  const property = $('#property').value, value = $('#value').value;
  if (!CSS.supports(property, value)) return toast('That is not a valid CSS value for this property.');
  if (selected.occurrences > 1 && !$('#scope').value) return toast('Choose the scope for this repeated source element.');
  await act('stage', { id: selected.id, file: selected.source.file, property, value, variant: $('#variant').value, occurrences: selected.occurrences, scope: selected.occurrences > 1 ? $('#scope').value : 'selected-source' }).catch(() => {});
};
$('#property').onchange = propertyValue;
$('#color').oninput = () => $('#value').value = $('#color').value;
$('#scope').onchange = () => api('/api/event', { type: 'scope-changed', details: $('#scope').value }).catch(() => {});
$('#discard').onclick = () => act('discard').catch(() => {});
$('#apply').onclick = () => act('apply').then(() => toast('Changes applied to original source.')).catch(() => {});
$('#undo').onclick = () => act('undo').catch(() => {});
$('#validate').onclick = () => { $('[data-tab="protection"]').click(); act('validate', {}, false).catch(() => {}); };
$('#restore').onclick = async () => {
  try { const report = await act('restore-preview', {}, false); if (!report) return;
    if (!report.files.length) return toast('The current source already matches your starting checkpoint.');
    if (report.conflicts.length) return toast('Restore blocked by external changes: ' + report.conflicts.join(', '));
    if (await confirmAction('Restore the starting checkpoint?', 'These files will return to their session-start contents. Shared files may affect other pages. This action is recorded.', report.files.join('\n'), 'Restore checkpoint')) await act('restore', { checkpoint: report.checkpoint });
  } catch {}
};
$('#recover').onclick = async () => { if (await confirmAction('Recover interrupted write?', 'Roll back only files that still match the saved transaction versions. External changes will block recovery.', state.session.recovery.files.join('\n'), 'Recover')) await act('recover').catch(() => {}); };
$('#export').onclick = async () => {
  const data = await api('/api/history'); const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = `pagecraft-${state.session.id}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('#reload').onclick = () => { refreshFrame(); api('/api/event', { type: 'preview-reloaded' }).catch(() => {}); };
$('#inspect').onclick = () => { inspect = !inspect; $('#inspect').textContent = inspect ? 'Inspect on' : 'Interact'; $('#preview').contentWindow.postMessage({ channel: state.channel, type: 'inspect-mode', enabled: inspect }, state.previewOrigin); };
document.querySelectorAll('[data-width]').forEach(button => button.onclick = () => {
  width = Number(button.dataset.width); document.querySelectorAll('[data-width]').forEach(b => b.classList.toggle('active', b === button)); scaleFrame();
  if (state.session) api('/api/event', { type: 'viewport-changed', details: String(width) }).catch(() => {});
});
document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => {
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b === button));
  $('#changes').hidden = button.dataset.tab !== 'changes'; $('#protection').hidden = button.dataset.tab !== 'protection';
});
addEventListener('resize', scaleFrame);
const bootstrap = await (await fetch('/bootstrap')).json(); token = bootstrap.token;
state = await api('/api/state'); render();
if (bootstrap.last) { $('#folder').value = bootstrap.last.root; await act('connect', bootstrap.last).catch(() => {}); }
setInterval(async () => { if (pending) { try { const fresh = await api('/api/state'); $('#status').textContent = fresh.status; } catch {} } }, 2000);
