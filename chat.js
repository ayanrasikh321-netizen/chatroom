// Random chat, public rooms and private messages.
import { h, api, toast, sheet, confirmSheet, avatar, ago, clock, icon, reportSheet, listen, typer, typingDots, composer, state, go } from './ui.js';

const bubble = (m) => h('div', { class: 'msg ' + (m.mine ? 'me' : 'them') }, m.text, h('small', {}, clock(m.t)));
const toBottom = (el) => { el.scrollTop = el.scrollHeight; };
const NOTE = 'Be kind. Contact details and links are blocked here to protect everyone’s privacy.';

// ================= RANDOM CHAT =================
export async function random(root) {
  root.className = 'flush';
  const wrap = h('div', { class: 'chatview' });
  root.append(wrap);
  const offs = [];
  let S = await api('/random/state');
  let prefs = { gender: 'any', year: 'any' };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem('cu-prefs') || '{}') }; } catch { /* ignore */ }
  const ui = {}; // live references to the chat screen

  const savePrefs = () => { try { localStorage.setItem('cu-prefs', JSON.stringify(prefs)); } catch { /* ignore */ } };
  const seg = (key, items) => {
    const el = h('div', { class: 'seg' }, items.map(([v, l]) => h('button', { class: prefs[key] === v ? 'on' : '', onclick: (e) => { prefs[key] = v; savePrefs(); [...el.children].forEach((c) => c.classList.toggle('on', c === e.target)); } }, l)));
    return el;
  };

  function render() {
    ui.msgs = null;
    if (S.status === 'chat') return buildChat();
    if (S.status === 'waiting') {
      wrap.replaceChildren(h('div', { class: 'center' }, h('div', { class: 'orb' }, '👀'), h('h2', { class: 'h2' }, 'Looking for someone…'),
        h('p', { class: 'muted sm' }, 'Another student will appear as soon as one is online and fits your filters. Open filters match faster.'),
        h('button', { class: 'btn ghost', onclick: async () => { await api('/random/cancel', 'POST'); S = { status: 'idle' }; render(); } }, 'Cancel')));
      return;
    }
    const me = state.me;
    wrap.replaceChildren(h('div', { style: 'padding:14px;overflow-y:auto' },
      h('div', { class: 'card stack' },
        h('div', { class: 'center', style: 'padding:6px' }, h('div', { class: 'orb', style: 'width:84px;height:84px;font-size:2rem;animation-duration:3s' }, '🎲'), h('h2', { class: 'h2' }, 'Talk to a random student'), h('p', { class: 'muted sm' }, 'You’ll both stay anonymous. No names, no profiles, just a conversation.')),
        h('div', { class: 'field' }, h('label', {}, 'I’d like to talk to'), seg('gender', [['any', 'Anyone'], ['male', 'Boys'], ['female', 'Girls']])),
        h('div', { class: 'field' }, h('label', {}, 'Academic year'), seg('year', [['any', 'Any year'], ['same', 'My year'], ['different', 'Other years']])),
        (prefs.gender !== 'any' && me.gender === 'hidden') || (prefs.year !== 'any' && !me.year)
          ? h('p', { class: 'muted xs' }, 'To use a filter, set your gender or year in Profile. They stay private and are only used for matching. People who hide theirs can’t be matched by that filter.') : null,
        h('button', { class: 'btn primary wide', onclick: start }, 'Start chatting')),
      h('p', { class: 'muted xs', style: 'text-align:center;margin-top:14px' }, 'Random chats are never saved. If you report someone, only the last messages go to moderators.')));
  }

  async function start() {
    try {
      const r = await api('/random/join', 'POST', { prefs });
      S = r.status === 'matched' ? { status: 'chat', chat: r.chat, msgs: [] } : { status: 'waiting' };
      render();
    } catch (e) { toast(e.message, 'err'); }
  }
  async function next() {
    try {
      const r = await api('/random/next', 'POST', { prefs });
      S = r.status === 'matched' ? { status: 'chat', chat: r.chat, msgs: [] } : { status: 'waiting' };
      render();
    } catch (e) { toast(e.message, 'err'); }
  }

  function buildChat() {
    const c = S.chat;
    const msgs = h('div', { class: 'msgs' });
    const dots = typingDots();
    const banner = h('div', { class: 'banner hidden' });
    ui.msgs = msgs; ui.dots = dots; ui.banner = banner;
    S.msgs.forEach((m) => msgs.append(bubble(m)));
    msgs.prepend(h('div', { class: 'sys' }, 'You’re chatting with an anonymous student. Say hi 👋'));
    const keepBtn = h('button', { class: 'btn sm ghost', onclick: async () => {
      try { const r = await api('/random/keep', 'POST'); if (!r.kept) { keepBtn.textContent = 'Waiting for them…'; keepBtn.disabled = true; } } catch (e) { toast(e.message, 'err'); }
    } }, '💜 Keep');
    ui.keepBtn = keepBtn;
    const type = typer((on) => api('/random/typing', 'POST', { on }).catch(() => {}));
    const comp = composer({ placeholder: 'Say something kind…', max: 600, onType: type, onSend: async (text) => {
      const r = await api('/random/send', 'POST', { chat: c.id, text });
      S.msgs.push(r.msg); msgs.append(bubble(r.msg)); toBottom(msgs);
    } });
    ui.footer = comp.el;
    wrap.replaceChildren(
      h('div', { class: 'chead' },
        avatar(c.partner.avatar, 38),
        h('div', { class: 't grow' }, h('b', {}, c.partner.name), h('div', {}, h('i', { class: 'dot on' }), 'Anonymous student')),
        keepBtn,
        h('button', { class: 'btn sm primary', onclick: next, 'aria-label': 'Next person' }, 'Next'),
        h('button', { class: 'iconbtn', 'aria-label': 'More', onclick: () => moreMenu(c) }, icon('more'))),
      banner, msgs, dots, comp.el);
    toBottom(msgs);
  }

  function moreMenu(c) {
    const close = sheet('', h('div', { class: 'choices' },
      h('button', { class: 'choice', onclick: async () => { close(); await api('/random/end', 'POST'); S = { status: 'idle' }; render(); } }, '👋 End this chat'),
      h('button', { class: 'choice', onclick: () => { close(); reportChat(c.id); } }, '🚩 Report this person'),
      h('button', { class: 'choice', onclick: async () => { close(); if (await confirmSheet('Block this person?', 'You will never be matched with them again.', 'Block', true)) { await api('/random/block', 'POST', { chat: c.id }); S = { status: 'idle' }; render(); toast('Blocked'); } } }, '⛔ Block')));
  }
  function reportChat(id) {
    reportSheet({ canBlock: true, submit: async (reason, block) => { await api('/random/report', 'POST', { chat: id, reason, block }); if (S.status === 'chat') { S = { status: 'idle' }; render(); } else markEnded(true); } });
  }

  function markEnded(reported) {
    if (!ui.msgs) return;
    const c = S.chat;
    ui.dots?.classList.add('hidden');
    ui.msgs.append(h('div', { class: 'sys' }, reported ? 'Reported. Thanks for keeping the community safe.' : 'This person left the chat'));
    toBottom(ui.msgs);
    ui.footer.replaceWith(h('div', { class: 'endbar' },
      h('button', { class: 'btn primary', onclick: next }, 'Find someone new'),
      reported ? null : h('button', { class: 'btn ghost', onclick: () => reportChat(c.id) }, 'Report'),
      h('button', { class: 'btn ghost', onclick: async () => { await api('/random/end', 'POST'); S = { status: 'idle' }; render(); } }, 'Done')));
    ui.keepBtn?.classList.add('hidden');
    S.status = 'ended';
  }

  offs.push(listen('matched', (d) => { if (S.status === 'chat' && S.chat.id === d.chat.id) return; S = { status: 'chat', chat: d.chat, msgs: [] }; render(); }));
  offs.push(listen('rmsg', (d) => {
    if (S.status !== 'chat' || d.chat !== S.chat.id) return;
    S.msgs.push(d.msg); ui.msgs.append(bubble(d.msg)); ui.dots.classList.add('hidden'); toBottom(ui.msgs);
  }));
  let tt;
  offs.push(listen('rtyping', (d) => {
    if (S.status !== 'chat' || d.chat !== S.chat.id) return;
    ui.dots.classList.toggle('hidden', !d.on); toBottom(ui.msgs);
    clearTimeout(tt); if (d.on) tt = setTimeout(() => ui.dots?.classList.add('hidden'), 4500);
  }));
  offs.push(listen('rended', (d) => { if (S.status === 'chat' && d.chat === S.chat.id) markEnded(false); }));
  offs.push(listen('rkeep_req', () => {
    if (!ui.banner) return;
    ui.banner.classList.remove('hidden');
    ui.banner.replaceChildren(h('span', {}, 'They’d like to keep chatting in private Messages.'), h('button', { class: 'btn sm primary', onclick: () => ui.keepBtn?.click() }, 'Keep'));
  }));
  offs.push(listen('rkept', (d) => {
    if (!ui.banner) return;
    ui.banner.classList.remove('hidden');
    ui.banner.replaceChildren(h('span', {}, '💜 Saved to Messages. You both chose this.'), h('button', { class: 'btn sm primary', onclick: () => go('#/messages/' + d.conv) }, 'Open'));
    ui.keepBtn?.classList.add('hidden');
  }));
  offs.push(listen('rqueue_timeout', () => { S = { status: 'idle' }; render(); toast('No one was available. Try again in a bit.'); }));

  render();
  return () => offs.forEach((f) => f());
}

// ================= ROOMS =================
export async function rooms(root) {
  const r = await api('/rooms');
  const grid = h('div', { class: 'rooms' }, r.rooms.map((x) => h('a', { class: 'room', href: '#/rooms/' + x.id },
    h('div', { class: 'e' }, x.emoji), h('b', {}, x.name), h('span', {}, x.description), h('span', {}, h('i', { class: 'dot' + (x.online ? ' on' : '') }), x.online + ' online'))));
  const create = () => {
    const name = h('input', { placeholder: 'Room name (letters and numbers)', maxlength: 30 });
    const desc = h('input', { placeholder: 'What is this room about?', maxlength: 100 });
    const emo = h('input', { placeholder: '💬', maxlength: 4, style: 'width:70px;text-align:center', value: '💬' });
    const close = sheet('Create a room', h('div', {}, h('div', { class: 'row' }, emo, name), h('div', { style: 'height:8px' }), desc,
      h('p', { class: 'muted xs', style: 'margin:8px 0' }, 'Rooms are public to everyone at the college and moderated like the rest of the app.'),
      h('button', { class: 'btn primary wide', onclick: async () => {
        try { const res = await api('/rooms', 'POST', { name: name.value, description: desc.value, emoji: emo.value }); close(); go('#/rooms/' + res.room.id); } catch (e) { toast(e.message, 'err'); }
      } }, 'Create')));
  };
  root.append(h('div', { class: 'row' }, h('h2', { class: 'h2 grow' }, 'Chat rooms'), h('button', { class: 'btn sm primary', onclick: create }, '+ New room')),
    h('p', { class: 'muted sm', style: 'margin:4px 0 12px' }, 'Pick a topic and join the conversation. You appear with your anonymous name.'), grid);
}

export async function roomView(root, id) {
  root.className = 'flush';
  const offs = [];
  const info = (await api(`/rooms/${id}/enter`, 'POST')).room;
  const first = await api(`/rooms/${id}/messages`);
  const msgs = h('div', { class: 'msgs' });
  const count = h('span', {}, info.online + ' online');
  let oldest = first.messages[0]?.id, last = null;

  const row = (m) => {
    const el = h('div', {});
    if (!m.mine) {
      const who = h('div', { class: 'who' }, avatar(m.user.avatar, 18), m.user.name);
      el.append(who);
    }
    const b = h('div', { class: 'msg ' + (m.mine ? 'me' : 'them') }, m.text, h('small', {}, clock(m.t)));
    el.append(b);
    if (!m.mine) b.addEventListener('click', () => {
      const old = el.querySelector('.acts'); if (old) return old.remove();
      el.append(h('div', { class: 'acts' },
        h('button', { class: 'chip', onclick: async () => { try { const r = await api('/dm/start', 'POST', { userId: m.user.id }); go('#/messages/' + r.conv); } catch (e) { toast(e.message, 'err'); } } }, '✉️ Message'),
        h('button', { class: 'chip', onclick: () => reportSheet({ submit: (rs) => api('/report', 'POST', { type: 'room_msg', id: m.id, reason: rs }) }) }, '🚩 Report'),
        h('button', { class: 'chip', onclick: async () => { if (await confirmSheet('Block ' + m.user.name + '?', 'You won’t see each other’s messages anywhere.', 'Block', true)) { await api('/block', 'POST', { userId: m.user.id }); el.remove(); toast('Blocked'); } } }, '⛔ Block')));
    });
    el.style.display = 'flex'; el.style.flexDirection = 'column'; el.style.alignItems = m.mine ? 'flex-end' : 'flex-start';
    return el;
  };
  first.messages.forEach((m) => msgs.append(row(m)));
  if (first.messages.length >= 50) msgs.prepend(h('button', { class: 'btn ghost sm', style: 'align-self:center', onclick: async (e) => {
    const r = await api(`/rooms/${id}/messages?before=${oldest}`);
    if (r.messages.length) oldest = r.messages[0].id;
    const btn = e.target; const prevH = msgs.scrollHeight;
    r.messages.reverse().forEach((m) => btn.after(row(m)));
    if (r.messages.length < 50) btn.remove();
    msgs.scrollTop = msgs.scrollHeight - prevH;
  } }, 'Load earlier messages'));
  if (!first.messages.length) msgs.append(h('div', { class: 'sys' }, 'No messages yet. Start the conversation!'));

  const comp = composer({ placeholder: `Message ${info.name}…`, max: 600, onSend: async (text) => {
    const r = await api(`/rooms/${id}/send`, 'POST', { text });
    msgs.querySelector('.sys')?.remove(); msgs.append(row(r.msg)); toBottom(msgs);
  } });
  root.append(h('div', { class: 'chatview' },
    h('div', { class: 'chead' }, h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: () => go('#/rooms') }, icon('back')),
      h('div', { style: 'font-size:1.5rem' }, info.emoji), h('div', { class: 't grow' }, h('b', {}, info.name), h('div', {}, h('i', { class: 'dot on' }), count)),
      h('button', { class: 'iconbtn', 'aria-label': 'More', onclick: () => {
        const close = sheet(info.name, h('div', { class: 'choices' }, h('button', { class: 'choice', onclick: () => { close(); if (!info.builtin) reportSheet({ submit: (r) => api('/report', 'POST', { type: 'room', id, reason: r }) }); else toast('Report individual messages by tapping them.'); } }, info.builtin ? 'ℹ️ Tap a message to message, report or block' : '🚩 Report this room')));
      } }, icon('more'))),
    info.note ? h('div', { class: 'banner warn' }, info.note) : h('div', { class: 'banner' }, NOTE),
    msgs, comp.el));
  toBottom(msgs);
  offs.push(listen('room_msg', (d) => { if (d.room !== id) return; msgs.querySelector('.sys')?.remove(); const near = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 140; msgs.append(row(d.msg)); if (near) toBottom(msgs); }));
  offs.push(listen('room_presence', (d) => { if (d.room === id) count.textContent = d.online + ' online'; }));
  return () => { offs.forEach((f) => f()); api(`/rooms/${id}/leave`, 'POST').catch(() => {}); };
}

// ================= PRIVATE MESSAGES =================
export async function messages(root) {
  const offs = [];
  const box = h('div', { class: 'card list' });
  async function load() {
    const r = await api('/dm');
    state.unread = r.convs.reduce((a, c) => a + c.unread, 0);
    document.dispatchEvent(new CustomEvent('unread'));
    box.replaceChildren(...(r.convs.length ? r.convs.map((c) => h('a', { class: 'item', href: '#/messages/' + c.id },
      avatar(c.partner.avatar, 46),
      h('div', { class: 'm' }, h('b', {}, c.partner.name, ' ', h('i', { class: 'dot' + (c.partner.online ? ' on' : ''), style: 'margin:0 0 1px 4px' })), h('span', {}, c.last ? (c.last.mine ? 'You: ' : '') + c.last.text : 'Say hi')),
      h('div', { style: 'text-align:right' }, h('div', { class: 'muted xs' }, ago(c.t)), c.unread ? h('div', { class: 'unread' }, c.unread) : null))) : [h('div', { class: 'empty' }, h('b', {}, 'No private chats yet'), 'Tap “Keep” in a random chat when you both click it, or tap someone’s message in a room to say hi. Everyone stays anonymous.')]));
  }
  root.append(h('h2', { class: 'h2' }, 'Messages'), h('p', { class: 'muted sm', style: 'margin:4px 0 12px' }, 'Private, anonymous conversations.'), box);
  await load();
  for (const t of ['dm', 'dm_sync', 'dm_read', 'dm_gone']) offs.push(listen(t, load));
  return () => offs.forEach((f) => f());
}

export async function thread(root, id) {
  root.className = 'flush';
  const offs = [];
  const r = await api('/dm/' + id);
  const conv = r.conv;
  const msgs = h('div', { class: 'msgs' });
  const dots = typingDots();
  const status = h('div', {}, h('i', { class: 'dot' + (conv.partner.online ? ' on' : '') }), 'Anonymous');
  const byId = new Map();

  const rx = (m) => Object.entries(m.reactions || {}).map(([e, n]) => e + (n > 1 ? n : '')).join(' ');
  const draw = (m) => {
    const el = byId.get(m.id) || h('div', { style: 'display:flex;flex-direction:column' });
    el.style.alignItems = m.mine ? 'flex-end' : 'flex-start';
    const gone = m.removed;
    const b = h('div', { class: 'msg ' + (m.mine ? 'me' : 'them') + (gone ? ' gone' : '') },
      gone ? (gone === 'deleted' ? 'Message deleted' : 'Removed by moderators') : m.text,
      h('small', {}, clock(m.t)), Object.keys(m.reactions || {}).length ? h('span', { class: 'rx' }, rx(m)) : null);
    el.replaceChildren(b);
    if (!gone) b.addEventListener('click', () => {
      if (el.querySelector('.acts')) return el.querySelector('.acts').remove();
      const bar = h('div', { class: 'acts' + (m.mine ? ' me' : '') },
        ['❤️', '😂', '😮', '😢', '👍', '🔥'].map((e) => h('button', { class: 'chip' + (m.my === e ? ' on' : ''), onclick: () => api(`/dm/${id}/react`, 'POST', { msgId: m.id, emoji: m.my === e ? '' : e }).catch((er) => toast(er.message, 'err')) }, e)),
        m.mine ? h('button', { class: 'chip', onclick: () => api(`/dm/${id}/delete`, 'POST', { msgId: m.id }).catch((er) => toast(er.message, 'err')) }, '🗑 Delete')
          : h('button', { class: 'chip', onclick: () => reportSheet({ submit: (rs) => api('/report', 'POST', { type: 'dm', id: m.id, reason: rs }) }) }, '🚩 Report'));
      el.append(bar);
    });
    if (!byId.has(m.id)) { byId.set(m.id, el); msgs.append(el); }
    return el;
  };
  r.messages.forEach(draw);
  if (!r.messages.length) msgs.append(h('div', { class: 'sys' }, 'Say hi. You’re both anonymous here.'));

  const type = typer((on) => api(`/dm/${id}/typing`, 'POST', { on }).catch(() => {}));
  const comp = composer({ placeholder: 'Message…', max: 1000, onType: type, onSend: async (text) => {
    const res = await api(`/dm/${id}/send`, 'POST', { text });
    msgs.querySelector('.sys')?.remove(); if (!byId.has(res.msg.id)) draw(res.msg); toBottom(msgs);
  } });
  const markRead = () => api(`/dm/${id}/read`, 'POST').catch(() => {});

  root.append(h('div', { class: 'chatview' },
    h('div', { class: 'chead' }, h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: () => go('#/messages') }, icon('back')),
      avatar(conv.partner.avatar, 38), h('div', { class: 't grow' }, h('b', {}, conv.partner.name), status),
      h('button', { class: 'iconbtn', 'aria-label': 'More', onclick: () => {
        const close = sheet(conv.partner.name, h('div', { class: 'choices' },
          h('button', { class: 'choice', onclick: async () => { close(); if (await confirmSheet('Block ' + conv.partner.name + '?', 'They won’t be able to message you and you won’t see each other anywhere.', 'Block', true)) { await api('/block', 'POST', { userId: conv.partner.id }); go('#/messages'); } } }, '⛔ Block'),
          h('button', { class: 'choice', onclick: () => { close(); reportSheet({ title: 'Report ' + conv.partner.name, submit: (rs) => api('/report', 'POST', { type: 'user', id: conv.partner.id, reason: rs }) }); } }, '🚩 Report this person (tap a message to report it)'),
          h('button', { class: 'choice', onclick: async () => { close(); if (await confirmSheet('Delete conversation?', 'This deletes it for both of you.', 'Delete', true)) { await api(`/dm/${id}/clear`, 'POST'); go('#/messages'); } } }, '🗑 Delete conversation')));
      } }, icon('more'))),
    h('div', { class: 'banner' }, `Messages are deleted automatically after ${r.retentionDays} days. Tap a message to react, delete or report.`),
    msgs, dots, comp.el));
  toBottom(msgs);
  markRead();

  offs.push(listen('dm', (d) => { if (d.conv !== +id) return; msgs.querySelector('.sys')?.remove(); draw(d.msg); dots.classList.add('hidden'); toBottom(msgs); markRead(); }));
  offs.push(listen('dm_sync', (d) => { if (d.conv === +id && !byId.has(d.msg.id)) { draw(d.msg); toBottom(msgs); } }));
  offs.push(listen('dm_update', (d) => { if (d.conv === +id) draw(d.msg); }));
  offs.push(listen('dm_gone', (d) => { if (d.conv === +id) { toast('This conversation was deleted'); go('#/messages'); } }));
  let tt;
  offs.push(listen('dm_typing', (d) => { if (d.conv !== +id) return; dots.classList.toggle('hidden', !d.on); toBottom(msgs); clearTimeout(tt); if (d.on) tt = setTimeout(() => dots.classList.add('hidden'), 4500); }));
  return () => offs.forEach((f) => f());
}
