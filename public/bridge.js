(() => {
  const config = window.__PAGECRAFT;
  if (!config || config.mode !== 'candidate' || parent === window) return;
  let selected = null, enabled = true;
  const box = document.createElement('div');
  box.id = '__pagecraft-selection';
  box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;box-shadow:0 0 0 1px white;display:none;box-sizing:border-box';
  document.body.append(box);
  const send = (type, data) => parent.postMessage({ channel: config.channel, type, ...data }, config.origin);
  function describe(el) {
    const id = el.getAttribute('data-pagecraft-id');
    const style = getComputedStyle(el), rect = el.getBoundingClientRect();
    return { id, tag: el.tagName.toLowerCase(), label: (el.textContent || '').trim().slice(0, 80),
      occurrences: document.querySelectorAll(`[data-pagecraft-id="${id}"]`).length,
      rect: { width: Math.round(rect.width), height: Math.round(rect.height) },
      styles: Object.fromEntries(['color','background-color','width','height','max-width','min-width','padding','margin','gap','border-radius','font-size'].map(p => [p, style.getPropertyValue(p)])) };
  }
  function outline() {
    if (!selected?.isConnected || !enabled) { box.style.display = 'none'; return; }
    const r = selected.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }
  document.addEventListener('click', event => {
    if (!enabled) return;
    event.preventDefault(); event.stopPropagation();
    const target = event.target.closest('[data-pagecraft-id]');
    if (!target) { send('unmapped', {}); return; }
    selected = target; outline(); send('selected', describe(target));
  }, true);
  addEventListener('scroll', outline, true); addEventListener('resize', outline);
  addEventListener('message', event => {
    if (event.origin !== config.origin || event.source !== parent || event.data?.channel !== config.channel) return;
    if (event.data.type === 'inspect-mode') { enabled = event.data.enabled; outline(); }
    if (event.data.type === 'select') { selected = document.querySelector(`[data-pagecraft-id="${CSS.escape(event.data.id)}"]`); if (selected) { outline(); send('selected', describe(selected)); } }
  });
  send('ready', {});
})();
