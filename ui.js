// Small UI toolkit shared by every screen: DOM builder, API calls, sheets, toasts, avatars.
export const state = { me: null, college: '', unread: 0 };
export const bus = new EventTarget();
export const listen = (type, fn) => {
  const f = (e) => fn(e.detail);
  bus.addEventListener(type, f);
  return () => bus.removeEventListener(type, f);
};

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);

export async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) {
    if (r.status === 401) bus.dispatchEvent(new CustomEvent('signedout'));
    if (r.status === 403 && data.code === 'suspended') bus.dispatchEvent(new CustomEvent('suspended', { detail: data }));
    const e = new Error(data.error || 'Something went wrong. Please try again.');
    e.status = r.status; e.data = data;
    throw e;
  }
  return data;
}

export function toast(text, kind = '', onclick) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: 'toast ' + kind, onclick: () => { onclick?.(); t.remove(); } }, text);
  box.append(t);
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => t.remove(), 3600);
}

export function sheet(title, body) {
  const back = h('div', { class: 'backdrop' });
  const close = () => { back.classList.remove('in'); setTimeout(() => back.remove(), 180); };
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.append(h('div', { class: 'sheet' }, h('div', { class: 'grab' }), title ? h('h3', {}, title) : null, body));
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add('in'));
  return close;
}

export function confirmSheet(title, text, label = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    const close = sheet(title, h('div', {},
      h('p', { class: 'muted' }, text),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn ghost grow', onclick: () => { close(); resolve(false); } }, 'Cancel'),
        h('button', { class: 'btn grow ' + (danger ? 'danger' : 'primary'), onclick: () => { close(); resolve(true); } }, label))));
  });
}

export function avatar(av, size = 40) {
  const [emoji, hue] = String(av || '🙂,260').split(',');
  const el = h('div', { class: 'avatar' }, emoji);
  el.style.cssText = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.55)}px;background:linear-gradient(135deg,hsl(${hue} 65% 46%),hsl(${(+hue + 55) % 360} 65% 28%))`;
  return el;
}

export function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  if (s < 7 * 86400) return Math.round(s / 86400) + 'd';
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
export const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  random: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  confessions: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  rooms: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  messages: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  send: '<path d="m22 2-7 20-4-9-9-4zM22 2 11 13"/>',
  next: '<path d="m5 4 10 8-10 8zM19 5v14"/>',
};
export function icon(name, size = 22) {
  const s = h('span', { class: 'ico' });
  s.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return s;
}

let REASONS = null;
// submit(reason, alsoBlock) performs the actual report call
export async function reportSheet({ submit, canBlock = false, title = 'Report' }) {
  REASONS ||= (await api('/report/reasons')).reasons;
  let pick = 'harassment', block = false;
  const list = h('div', { class: 'choices' });
  for (const [k, label] of Object.entries(REASONS)) {
    const b = h('button', { class: 'choice' + (k === pick ? ' on' : ''), onclick: () => { pick = k; [...list.children].forEach((c) => c.classList.toggle('on', c === b)); } }, label);
    list.append(b);
  }
  const blk = canBlock ? h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { block = e.target.checked; } }), ' Also block this person') : null;
  const btn = h('button', { class: 'btn danger wide', onclick: async () => {
    btn.disabled = true;
    try { await submit(pick, block); close(); toast('Thanks. A moderator will review this.'); } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  } }, 'Send report');
  const close = sheet(title, h('div', {}, h('p', { class: 'muted sm' }, 'Moderators review reports. The person is never told who reported them.'), list, blk, btn));
}

export function typer(send) {
  let on = false, timer;
  return () => {
    if (!on) { on = true; send(true); }
    clearTimeout(timer);
    timer = setTimeout(() => { on = false; send(false); }, 2500);
  };
}
export function typingDots() { return h('div', { class: 'typing hidden' }, h('span'), h('span'), h('span')); }

// Textarea that sends on Enter (Shift+Enter for a new line) and grows as you type.
export function composer({ placeholder, max, onSend, onType }) {
  const input = h('textarea', { rows: 1, placeholder, maxlength: max });
  const fit = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; };
  const submit = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = ''; fit();
    try { await onSend(text); } catch (e) { toast(e.message, 'err'); input.value = text; fit(); }
    input.focus();
  };
  input.addEventListener('input', () => { fit(); onType?.(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  const el = h('div', { class: 'composer' }, input, h('button', { class: 'send', 'aria-label': 'Send', onclick: submit }, icon('send', 20)));
  return { el, input };
}

export const go = (hash) => { location.hash = hash; };
