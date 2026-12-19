// App shell: sign-in, onboarding, navigation, live connection, home and profile screens.
import { h, $, api, toast, sheet, confirmSheet, avatar, icon, state, bus, listen, go } from './ui.js';
import { confessions, compliments, polls, postCard, pollCard } from './feed.js';
import { random, rooms, roomView, messages, thread } from './chat.js';
import { adminView } from './admin.js';

const app = $('#app');
let es = null, cleanup = null, token = 0;

// ---------- sign in ----------
async function showAuth() {
  es?.close(); es = null;
  document.body.classList.remove('in');
  const cfg = await fetch('/api/config').then((r) => r.json());
  state.college = cfg.college;
  const email = h('input', { type: 'email', placeholder: `you${cfg.domains[0] ? '@' + cfg.domains[0] : '@college.edu'}`, autocomplete: 'email', inputmode: 'email' });
  const code = h('input', { placeholder: '6-digit code', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', style: 'letter-spacing:.4em;text-align:center;font-size:1.3rem' });
  const step2 = h('div', { class: 'stack hidden' });
  const dev = h('div', { class: 'devcode hidden' });
  const err = h('p', { class: 'sm', style: 'color:var(--danger);min-height:1.2em' });
  const sendBtn = h('button', { class: 'btn primary wide', onclick: request }, 'Send my code');
  const verifyBtn = h('button', { class: 'btn primary wide', onclick: verify }, 'Enter');
  async function request() {
    err.textContent = ''; sendBtn.disabled = true;
    try {
      const r = await api('/auth/request', 'POST', { email: email.value });
      step2.classList.remove('hidden');
      if (r.devCode) { dev.classList.remove('hidden'); dev.textContent = `Test mode: your code is ${r.devCode}`; }
      code.focus();
    } catch (e) { err.textContent = e.message; }
    sendBtn.disabled = false;
  }
  async function verify() {
    err.textContent = ''; verifyBtn.disabled = true;
    try {
      const r = await api('/auth/verify', 'POST', { email: email.value, code: code.value });
      state.me = r.me;
      r.isNew ? onboarding() : boot();
    } catch (e) { err.textContent = e.message; verifyBtn.disabled = false; }
  }
  email.addEventListener('keydown', (e) => { if (e.key === 'Enter') request(); });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(); });
  step2.append(h('p', { class: 'muted sm' }, 'We sent a code to your college email. It expires in 10 minutes.'), dev, code, verifyBtn);
  app.replaceChildren(h('div', { class: 'auth' },
    h('div', { class: 'logo', style: 'width:54px;height:54px;font-size:1.6rem;border-radius:18px' }, '◐'),
    h('div', { class: 'big' }, 'Campus ', h('em', {}, 'Unfiltered')),
    h('p', { class: 'muted' }, `A private, anonymous space for students of ${cfg.college}. Talk freely, make friends, share what’s on your mind.`),
    h('div', { class: 'card stack' },
      h('div', { class: 'field', style: 'margin-top:0' }, h('label', {}, 'College email'), email), sendBtn, step2, err),
    h('p', { class: 'muted xs' }, '🔒 Your email is only used once to confirm you’re a student, then it’s turned into an unreadable fingerprint. Nobody, including moderators, can see who you are.')));
}

function showSuspended(d) {
  es?.close(); es = null;
  const until = d.until > 4e12 ? 'permanently' : 'until ' + new Date(d.until).toLocaleString();
  app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'big' }, 'Account paused'), h('p', { class: 'muted' }, d.error || 'Your account is suspended.'), h('p', { class: 'sm' }, `Status: ${until}.`),
    h('p', { class: 'muted sm' }, 'Moderators keep this space safe for everyone. If you think this was a mistake, please contact the platform moderators at your college.'),
    h('button', { class: 'btn ghost', onclick: async () => { await api('/auth/logout', 'POST').catch(() => {}); location.reload(); } }, 'Sign out')));
}

// ---------- onboarding ----------
function onboarding() {
  const me = state.me;
  const holder = h('div', { class: 'row gap' });
  const draw = () => holder.replaceChildren(avatar(me.avatar, 72), h('div', { class: 'grow' }, h('div', { class: 'muted sm' }, 'Your anonymous self'), h('div', { class: 'h2' }, me.name)));
  draw();
  const shuffle = h('button', { class: 'btn ghost sm', onclick: async () => {
    const a = await api('/me/avatar', 'POST'); const n = await api('/me/name', 'POST', { random: true });
    Object.assign(me, n.me, { avatar: a.me.avatar }); draw();
  } }, '🎲 Shuffle');
  const gender = h('select', {}, [['hidden', 'Prefer not to say'], ['female', 'Female'], ['male', 'Male']].map(([v, l]) => h('option', { value: v }, l)));
  const year = h('select', {}, [['', 'Prefer not to say'], ['1', '1st year'], ['2', '2nd year'], ['3', '3rd year'], ['4', '4th year'], ['5', '5th year']].map(([v, l]) => h('option', { value: v }, l)));
  const agree = h('input', { type: 'checkbox' });
  const go1 = h('button', { class: 'btn primary wide', onclick: async () => {
    if (!agree.checked) return toast('Please accept the community rules to continue', 'err');
    await api('/me/profile', 'POST', { gender: gender.value, year: year.value });
    boot();
  } }, 'Enter Campus Unfiltered');
  app.replaceChildren(h('div', { class: 'auth' },
    h('div', { class: 'big' }, 'Welcome, ', h('em', {}, 'stranger')),
    h('p', { class: 'muted' }, 'You’re verified. From here on, nobody can see who you are.'),
    h('div', { class: 'card' }, holder, h('div', { style: 'height:10px' }), shuffle),
    h('div', { class: 'card' },
      h('b', {}, 'Optional: help with matching'),
      h('p', { class: 'muted xs' }, 'Private. Never shown to anyone. Only used if you choose matching filters in random chat.'),
      h('div', { class: 'field' }, h('label', {}, 'Gender'), gender), h('div', { class: 'field' }, h('label', {}, 'Academic year'), year)),
    h('div', { class: 'card' }, h('b', {}, 'Community rules'),
      h('ul', { class: 'rules' }, h('li', {}, 'Anonymous does not mean unaccountable. No harassment, bullying or hate.'), h('li', {}, 'Never try to identify, expose or pressure anyone.'), h('li', {}, 'Don’t share anyone’s private information or contact details.'), h('li', {}, 'Be gentle. If someone seems in danger, report it so moderators can act.'), h('li', {}, 'Rule-breakers get suspended or removed.')),
      h('label', { class: 'check' }, agree, 'I agree to follow these rules')),
    go1));
}

// ---------- shell and navigation ----------
const TABS = [['home', 'Home'], ['random', 'Random'], ['confessions', 'Confess'], ['rooms', 'Rooms'], ['messages', 'Messages'], ['profile', 'Profile']];

function buildShell() {
  document.body.classList.add('in');
  app.replaceChildren(
    h('header', { class: 'top' }, h('div', { class: 'brand' }, h('span', { class: 'logo' }, '◐'), 'Campus Unfiltered'), h('div', { class: 'online' }, h('i'), h('span', { id: 'onlineN' }, '…'), ' online')),
    h('main', { id: 'view' }),
    h('nav', { class: 'tabs' }, TABS.map(([k, label]) => h('a', { href: '#/' + k, id: 'tab-' + k }, icon(k), label, k === 'messages' ? h('span', { class: 'badge hidden', id: 'unreadBadge' }) : null))));
}

function paintNav() {
  const cur = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'home';
  const active = ['compliments', 'polls'].includes(cur) ? 'home' : cur === 'admin' ? 'profile' : cur;
  TABS.forEach(([k]) => $('#tab-' + k)?.classList.toggle('on', k === active));
  const b = $('#unreadBadge');
  if (b) { b.textContent = state.unread > 9 ? '9+' : state.unread; b.classList.toggle('hidden', !state.unread); }
}
document.addEventListener('unread', paintNav);

const ROUTES = [
  [/^#\/home$/, home], [/^#\/random$/, random], [/^#\/confessions$/, confessions], [/^#\/rooms$/, rooms],
  [/^#\/rooms\/([\w-]+)$/, roomView], [/^#\/messages$/, messages], [/^#\/messages\/(\d+)$/, thread],
  [/^#\/profile$/, profile], [/^#\/compliments$/, compliments], [/^#\/polls$/, polls], [/^#\/admin$/, adminView],
];

async function router() {
  if (!state.me || !$('#view')) return;
  const my = ++token;
  cleanup?.(); cleanup = null;
  const hash = location.hash || '#/home';
  // a fresh container per navigation, so a slow screen can never write into the next one
  const root = h('main', { id: 'view' });
  $('#view').replaceWith(root);
  paintNav();
  for (const [re, fn] of ROUTES) {
    const m = re.exec(hash);
    if (!m) continue;
    try {
      const c = await fn(root, ...m.slice(1));
      if (my !== token) c?.(); else cleanup = c;
    } catch (e) {
      if (my === token) root.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Oops'), e.message, h('div', { style: 'height:12px' }), h('button', { class: 'btn ghost', onclick: router }, 'Try again')));
    }
    return;
  }
  go('#/home');
}
window.addEventListener('hashchange', router);

// ---------- live connection ----------
const EVENTS = ['online', 'matched', 'rmsg', 'rtyping', 'rended', 'rkept', 'rkeep_req', 'rqueue_timeout', 'room_msg', 'room_presence', 'dm', 'dm_sync', 'dm_typing', 'dm_update', 'dm_read', 'dm_gone', 'post_new', 'notice', 'suspended', 'bye'];
function connect() {
  es?.close();
  es = new EventSource('/api/stream');
  for (const t of EVENTS) es.addEventListener(t, (e) => bus.dispatchEvent(new CustomEvent(t, { detail: JSON.parse(e.data || '{}') })));
}
listen('online', (d) => { const n = $('#onlineN'); if (n) n.textContent = d.n; });
listen('notice', (d) => toast(d.text));
listen('suspended', showSuspended);
listen('bye', () => location.reload());
listen('signedout', () => { if (state.me) { state.me = null; showAuth(); } });
const cur = () => (location.hash.match(/^#\/(\w+)(?:\/(\w+))?/) || []).slice(1);
listen('dm', (d) => {
  const [page, id] = cur();
  if (page === 'messages' && id === String(d.conv)) return;
  state.unread++; paintNav();
  if (page !== 'messages') toast(`✉️ ${d.from.name}: ${d.msg.text.slice(0, 40)}`, '', () => go('#/messages/' + d.conv));
});
listen('dm_read', async () => { const r = await api('/dm').catch(() => null); if (r) { state.unread = r.convs.reduce((a, c) => a + c.unread, 0); paintNav(); } });
listen('matched', () => { if (cur()[0] !== 'random') toast('🎲 You have a new random chat!', '', () => go('#/random')); });
listen('rmsg', (d) => { if (cur()[0] !== 'random') toast('🎲 New message in your random chat', '', () => go('#/random')); });

async function boot() {
  try {
    const r = await api('/me');
    state.me = r.me; state.college = r.college;
  } catch { return showAuth(); }
  buildShell(); connect();
  api('/dm').then((d) => { state.unread = d.convs.reduce((a, c) => a + c.unread, 0); paintNav(); }).catch(() => {});
  if (!location.hash) history.replaceState(null, '', '#/home');
  router();
}

// ---------- home ----------
async function home(root) {
  const d = await api('/home');
  const me = state.me;
  const quick = [['#/random', '🎲', 'Random chat', 'Meet someone new'], ['#/confessions', '🤫', 'Confess', 'Say it anonymously'], ['#/compliments', '💌', 'Compliments', 'Brighten a day'], ['#/polls', '📊', 'Polls', 'Ask the college']];
  root.append(
    h('section', { class: 'card hero' }, avatar(me.avatar, 58), h('div', { class: 'grow' }, h('div', { class: 'muted sm' }, 'Welcome back,'), h('div', { class: 'h2' }, me.name), h('div', { class: 'muted xs' }, `${Math.max(1, d.online)} student${d.online <= 1 ? '' : 's'} online right now`))),
    h('div', { class: 'quick' }, quick.map(([href, e, t, s]) => h('a', { href }, h('div', { class: 'e' }, e), h('b', {}, t), h('span', {}, s)))),
    h('div', { class: 'sec' }, h('b', {}, 'Trending confessions'), h('a', { href: '#/confessions' }, 'See all')),
    ...(d.posts.length ? d.posts.map((p) => postCard(p)) : [h('div', { class: 'card empty' }, h('b', {}, 'It’s quiet in here'), 'Be the first to post a confession.')]),
    ...(d.poll ? [h('div', { class: 'sec' }, h('b', {}, 'Latest poll'), h('a', { href: '#/polls' }, 'All polls')), pollCard(d.poll)] : []),
    ...(d.compliment ? [h('div', { class: 'sec' }, h('b', {}, 'Someone said…'), h('a', { href: '#/compliments' }, 'More')), h('div', { class: 'card comp' }, h('span', { class: 'chip tag' }, '💌 For: ' + d.compliment.to), h('p', { class: 'q' }, d.compliment.text))] : []));
}

// ---------- profile ----------
async function profile(root) {
  const me = state.me;
  const head = h('div', { class: 'card hero' });
  const drawHead = () => head.replaceChildren(avatar(me.avatar, 68), h('div', { class: 'grow' }, h('div', { class: 'h2' }, me.name), h('div', { class: 'muted xs' }, 'Only you know this is you')));
  drawHead();
  const gender = h('select', {}, [['hidden', 'Prefer not to say'], ['female', 'Female'], ['male', 'Male']].map(([v, l]) => h('option', { value: v, selected: me.gender === v }, l)));
  const year = h('select', {}, [['', 'Prefer not to say'], ['1', '1st year'], ['2', '2nd year'], ['3', '3rd year'], ['4', '4th year'], ['5', '5th year']].map(([v, l]) => h('option', { value: v, selected: String(me.year || '') === v }, l)));
  const saveProf = async () => { try { Object.assign(me, (await api('/me/profile', 'POST', { gender: gender.value, year: year.value })).me); toast('Saved'); } catch (e) { toast(e.message, 'err'); } };
  gender.addEventListener('change', saveProf); year.addEventListener('change', saveProf);
  const blocks = h('div', { class: 'list' });
  const loadBlocks = async () => {
    const r = await api('/blocks');
    blocks.replaceChildren(...(r.blocks.length ? r.blocks.map((b) => h('div', { class: 'item' }, avatar(b.avatar, 34), h('div', { class: 'm' }, h('b', {}, b.name)), h('button', { class: 'btn sm ghost', onclick: async () => { await api('/unblock', 'POST', { userId: b.id }); loadBlocks(); } }, 'Unblock'))) : [h('p', { class: 'muted sm' }, 'You haven’t blocked anyone.')]));
  };
  const renameSheet = () => {
    const input = h('input', { value: me.name, maxlength: 20 });
    const close = sheet('Change your anonymous name', h('div', {}, input, h('p', { class: 'muted xs', style: 'margin:8px 0' }, '3-20 letters, numbers or spaces. Don’t use your real name.'),
      h('div', { class: 'row gap' }, h('button', { class: 'btn ghost grow', onclick: async () => { try { Object.assign(me, (await api('/me/name', 'POST', { random: true })).me); drawHead(); close(); } catch (e) { toast(e.message, 'err'); } } }, '🎲 Random'),
        h('button', { class: 'btn primary grow', onclick: async () => { try { Object.assign(me, (await api('/me/name', 'POST', { name: input.value })).me); drawHead(); close(); } catch (e) { toast(e.message, 'err'); } } }, 'Save'))));
  };
  root.append(head,
    h('div', { class: 'row gap', style: 'margin:12px 0' },
      h('button', { class: 'btn ghost grow', onclick: renameSheet }, '✏️ Change name'),
      h('button', { class: 'btn ghost grow', onclick: async () => { Object.assign(me, (await api('/me/avatar', 'POST')).me); drawHead(); } }, '🎲 New avatar')),
    h('div', { class: 'card' }, h('b', {}, 'Private matching details'), h('p', { class: 'muted xs' }, 'Never shown to anyone. Used only for random-chat filters.'),
      h('div', { class: 'field' }, h('label', {}, 'Gender'), gender), h('div', { class: 'field' }, h('label', {}, 'Academic year'), year)),
    h('div', { class: 'card' }, h('b', {}, 'Blocked people'), blocks),
    h('div', { class: 'card' }, h('b', {}, 'How your privacy works'),
      h('ul', { class: 'rules' }, h('li', {}, 'We never store your email. Only an unreadable fingerprint, so you can sign back in.'), h('li', {}, 'Random chats are never saved. Private messages are deleted automatically after a few weeks.'), h('li', {}, 'Moderators see anonymous names only, and only for reported content.'), h('li', {}, 'Delete your account any time and your posts and messages are erased.'))),
    me.role === 'admin' ? h('a', { class: 'btn primary wide', style: 'display:block;text-align:center;text-decoration:none;margin-top:12px', href: '#/admin' }, '🛡️ Moderator dashboard') : null,
    h('div', { class: 'row gap', style: 'margin-top:12px' },
      h('button', { class: 'btn ghost grow', onclick: async () => { await api('/auth/logout', 'POST'); location.hash = ''; location.reload(); } }, 'Sign out'),
      h('button', { class: 'btn danger grow', onclick: async () => {
        if (await confirmSheet('Delete your account?', 'Your posts, comments and messages will be erased. This can’t be undone.', 'Delete forever', true)) { await api('/me/delete', 'POST'); location.hash = ''; location.reload(); }
      } }, 'Delete account')));
  loadBlocks();
}

boot();
