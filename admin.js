// Moderator dashboard. Shows anonymous names only. There is no way to look up a real identity.
import { h, api, toast, confirmSheet, sheet, avatar, ago, go, state } from './ui.js';

const clock = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export async function adminView(root) {
  if (state.me.role !== 'admin') { go('#/home'); return; }
  const tabs = [['overview', 'Overview'], ['reports', 'Reports'], ['users', 'People'], ['content', 'Content'], ['rooms', 'Rooms'], ['audit', 'Audit log']];
  let tab = 'overview';
  const body = h('div', {});
  const bar = h('div', { class: 'tabsbar' }, tabs.map(([k, l]) => h('button', { class: 'chip' + (k === tab ? ' on' : ''), onclick: (e) => { tab = k; [...bar.children].forEach((c) => c.classList.toggle('on', c === e.target)); show(); } }, l)));
  root.append(h('div', { class: 'row' }, h('h2', { class: 'h2 grow' }, '🛡️ Moderation'), h('a', { class: 'link', href: '#/profile' }, 'Close')),
    h('p', { class: 'muted xs', style: 'margin:2px 0 10px' }, 'You see anonymous names only. Real identities are not stored, so they cannot be revealed. Every action is logged.'), bar, body);

  const views = { overview, reports, users, content, rooms, audit };
  const show = async () => { body.replaceChildren(h('div', { class: 'empty' }, 'Loading…')); try { await views[tab](body); } catch (e) { body.replaceChildren(h('div', { class: 'empty' }, e.message)); } };
  show();
}

async function overview(box) {
  const { stats: s, analytics: a } = await api('/admin/stats');
  const cell = (n, l) => h('div', {}, h('b', {}, n), h('span', {}, l));
  const max = (arr) => Math.max(1, ...arr);
  const chart = (title, arr) => h('div', { style: 'margin-bottom:26px' }, h('div', { class: 'row' }, h('b', { class: 'sm grow' }, title), h('span', { class: 'muted xs' }, 'last 7 days')),
    h('div', { class: 'bars' }, arr.map((v, i) => h('div', { style: `height:${Math.max(4, (v / max(arr)) * 100)}%`, title: v }, h('span', {}, a.days[i].slice(8))))));
  box.replaceChildren(
    h('div', { class: 'card stack' }, h('div', { class: 'stat' }, cell(s.registered, 'students'), cell(s.onlineNow, 'online now'), cell(s.activeToday, 'active today')),
      h('div', { class: 'stat' }, cell(s.activeChats, 'live random chats'), cell(s.waiting, 'waiting to match'), cell(s.activeDms, 'active private chats')),
      h('div', { class: 'stat' }, cell(s.posts, 'confessions'), cell(s.comments, 'comments'), cell(s.roomMessages, 'room messages')),
      h('div', { class: 'stat' }, cell(s.openReports, 'open reports'), cell(s.autoHidden, 'auto-hidden'), cell(s.suspended, 'suspended'))),
    h('div', { style: 'height:12px' }),
    h('div', { class: 'card' }, chart('New students', a.joined), chart('Confessions', a.series.posts), chart('Room messages', a.series.room_msgs), chart('Random chat sessions', a.series.random_chats), chart('Random chat messages', a.series.random_msgs), chart('Private messages', a.series.dm_msgs)));
}

function actionSheet(r, done) {
  const days = h('select', {}, [1, 3, 7, 30].map((d) => h('option', { value: d }, d + (d === 1 ? ' day' : ' days'))));
  const act = (action, label, kind = 'ghost') => h('button', { class: 'btn ' + kind + ' wide', style: 'margin-top:8px', onclick: async () => {
    try { await api(`/admin/reports/${r.id}/resolve`, 'POST', { action, days: days.value }); close(); toast('Done'); done(); } catch (e) { toast(e.message, 'err'); }
  } }, label);
  const close = sheet('Resolve report', h('div', {}, h('p', { class: 'muted sm' }, `${r.user.name} · ${r.reason}`),
    act('dismiss', 'Dismiss (nothing wrong)'), act('remove', 'Remove content'), act('warn', 'Send a warning'),
    h('div', { class: 'row gap', style: 'margin-top:8px' }, h('span', { class: 'muted sm' }, 'Suspend for'), days), act('suspend', 'Remove content and suspend', 'danger'), act('ban', 'Remove content and ban permanently', 'danger')));
}

async function reports(box) {
  let status = 'open';
  const list = h('div', { class: 'stack' });
  const tabs = h('div', { class: 'tabsbar' }, [['open', 'Open'], ['resolved', 'Resolved']].map(([k, l]) => h('button', { class: 'chip' + (k === status ? ' on' : ''), onclick: (e) => { status = k; [...tabs.children].forEach((c) => c.classList.toggle('on', c === e.target)); load(); } }, l)));
  async function load() {
    const r = await api('/admin/reports?status=' + status);
    list.replaceChildren(...(r.reports.length ? r.reports.map((x) => h('div', { class: 'card' },
      h('div', { class: 'row' }, avatar(x.user.avatar || '🙂,260', 34), h('div', { class: 'grow' }, h('b', {}, x.user.name || 'unknown'), h('div', { class: 'muted xs' }, `${x.type.replace('_', ' ')} · ${x.reason} · ${ago(x.t)} · ${x.user.reports} report${x.user.reports === 1 ? '' : 's'} on this person`))),
      Array.isArray(x.evidence) ? h('div', {}, x.evidence.slice(-10).map((m) => h('div', { class: 'ev' }, h('b', {}, m.who === 'reporter' ? 'Reporter: ' : 'Reported: '), m.text))) : h('div', { class: 'ev' }, x.evidence || '(no text)'),
      status === 'open' ? h('button', { class: 'btn primary sm', onclick: () => actionSheet(x, load) }, 'Review') : h('div', { class: 'muted xs' }, 'Resolved: ' + x.resolution))) : [h('div', { class: 'empty' }, h('b', {}, 'All clear'), 'No reports here.')]));
  }
  box.replaceChildren(tabs, list);
  await load();
}

async function users(box) {
  const list = h('div', { class: 'stack' });
  const q = h('input', { placeholder: 'Search by anonymous name…' });
  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  async function load() {
    const r = await api('/admin/users?q=' + encodeURIComponent(q.value));
    list.replaceChildren(...(r.users.length ? r.users.map((u) => {
      const row = h('div', { class: 'card' }, h('div', { class: 'row' }, avatar(u.avatar, 38), h('div', { class: 'grow' }, h('b', {}, u.name, u.role === 'admin' ? ' 🛡️' : ''), h('div', { class: 'muted xs' }, `joined ${ago(u.joined)} ago · last seen ${u.lastSeen ? ago(u.lastSeen) + ' ago' : 'never'} · ${u.reports} report${u.reports === 1 ? '' : 's'}`)),
        u.bannedUntil ? h('span', { class: 'chip tag', style: 'color:var(--danger)' }, u.forever ? 'banned' : 'suspended until ' + clock(u.bannedUntil)) : null));
      if (u.role !== 'admin') row.append(h('div', { class: 'row gap', style: 'margin-top:10px' },
        u.bannedUntil ? h('button', { class: 'btn sm ghost', onclick: async () => { await api(`/admin/users/${u.id}/sanction`, 'POST', { action: 'unban' }); toast('Restored'); load(); } }, 'Lift suspension')
          : [h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmSheet('Suspend ' + u.name + ' for 3 days?', 'They will be signed out and can’t use the app until it ends.', 'Suspend', true)) { await api(`/admin/users/${u.id}/sanction`, 'POST', { action: 'suspend', days: 3 }); load(); } } }, 'Suspend 3 days'),
            h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmSheet('Ban ' + u.name + '?', 'This is permanent. Signing in again with the same college email stays blocked.', 'Ban', true)) { await api(`/admin/users/${u.id}/sanction`, 'POST', { action: 'ban' }); load(); } } }, 'Ban')]));
      return row;
    }) : [h('div', { class: 'empty' }, 'No one found. With no search, this lists reported or suspended people.')]));
  }
  box.replaceChildren(q, h('div', { style: 'height:10px' }), list);
  await load();
}

async function content(box) {
  let type = 'posts', hiddenOnly = false;
  const list = h('div', { class: 'stack' });
  const types = [['posts', 'Confessions'], ['comments', 'Comments'], ['room_msgs', 'Room messages'], ['compliments', 'Compliments'], ['polls', 'Polls']];
  const tb = h('div', { class: 'tabsbar' }, types.map(([k, l]) => h('button', { class: 'chip' + (k === type ? ' on' : ''), onclick: (e) => { type = k; [...tb.children].forEach((c) => c.classList.toggle('on', c === e.target)); load(); } }, l)));
  const flt = h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { hiddenOnly = e.target.checked; load(); } }), 'Only hidden / removed');
  async function load() {
    const r = await api(`/admin/content?type=${type}&hidden=${hiddenOnly ? 1 : 0}`);
    list.replaceChildren(...(r.items.length ? r.items.map((i) => h('div', { class: 'card' },
      h('div', { class: 'muted xs' }, `${i.user.name} · ${ago(i.t)}`, i.hidden === 1 ? ' · auto-hidden, awaiting review' : i.hidden === 2 ? ' · removed' : ''),
      h('p', { style: 'white-space:pre-wrap;margin:6px 0' }, i.text),
      h('button', { class: 'btn sm ' + (i.hidden ? 'primary' : 'danger'), onclick: async () => { await api('/admin/content/hide', 'POST', { type, id: i.id, hidden: !i.hidden }); load(); } }, i.hidden ? 'Restore' : 'Remove'))) : [h('div', { class: 'empty' }, 'Nothing here.')]));
  }
  box.replaceChildren(tb, flt, list);
  await load();
}

async function rooms(box) {
  const list = h('div', { class: 'card list' });
  async function load() {
    const r = await api('/admin/rooms');
    list.replaceChildren(...r.rooms.map((x) => h('div', { class: 'item' }, h('div', { style: 'font-size:1.4rem' }, x.emoji), h('div', { class: 'm' }, h('b', {}, x.name + (x.hidden ? ' (removed)' : '')), h('span', {}, `${x.messages} messages · ${x.builtin ? 'built-in' : 'custom'}`)),
      h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmSheet('Clear all messages in ' + x.name + '?', 'This can’t be undone.', 'Clear', true)) { await api(`/admin/rooms/${x.id}/clear`, 'POST'); load(); } } }, 'Clear'),
      x.builtin ? null : h('button', { class: 'btn sm ' + (x.hidden ? 'primary' : 'danger'), style: 'margin-left:6px', onclick: async () => { await api(`/admin/rooms/${x.id}/remove`, 'POST', { restore: x.hidden }); load(); } }, x.hidden ? 'Restore' : 'Remove'))));
  }
  box.replaceChildren(list);
  await load();
}

async function audit(box) {
  const r = await api('/admin/audit');
  box.replaceChildren(h('div', { class: 'card list' }, ...(r.log.length ? r.log.map((l) => h('div', { class: 'item' }, h('div', { class: 'm' }, h('b', {}, `${l.admin} · ${l.action.replace(/_/g, ' ')}`), h('span', {}, `${l.target || ''} ${l.detail || ''}`), h('span', {}, clock(l.t))))) : [h('div', { class: 'empty' }, 'No actions yet.')])));
}
