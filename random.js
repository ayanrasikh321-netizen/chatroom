'use strict';
// Anonymous 1-to-1 random chat. Conversations live only in server memory and are never written to disk.
// If someone is reported, the last messages are copied into the report so a moderator can review them.
const C = require('./core');
const { get, run, now, err, route, rl, rlSoft, emit, isOnline, isBlocked, aliasFor, checkText, bump, hooks } = C;
const M = require('./moderation');

const queue = []; // { uid, gender, year, prefs, t }
const chats = new Map(); // chatId -> chat
const inChat = new Map(); // uid -> chatId
const ended = new Map(); // uid -> { chat, other, t }  (so a skipped chat can still be reported for 10 minutes)
const recent = new Map(); // uid -> { other, t }  (avoid instantly re-matching the same two people)
let msgSeq = 1;

const GENDERS = ['any', 'male', 'female'];
const YEARS = ['any', 'same', 'different'];

function cleanPrefs(p = {}) {
  return { gender: GENDERS.includes(p.gender) ? p.gender : 'any', year: YEARS.includes(p.year) ? p.year : 'any' };
}
const okGender = (p, o) => p.gender === 'any' || p.gender === o.gender;
const okYear = (p, self, o) => p.year === 'any' || (!!self.year && !!o.year && (p.year === 'same' ? self.year === o.year : self.year !== o.year));
const compatible = (x, y) => okGender(x.prefs, y) && okGender(y.prefs, x) && okYear(x.prefs, x, y) && okYear(y.prefs, y, x);

const dropFromQueue = (uid) => { const i = queue.findIndex((q) => q.uid === uid); if (i >= 0) queue.splice(i, 1); };
const other = (chat, uid) => (chat.a === uid ? chat.b : chat.a);
const view = (chat, uid) => {
  const o = other(chat, uid);
  const al = aliasFor(o, 'chat:' + chat.id);
  return { id: chat.id, partner: { name: al.name, avatar: al.avatar }, since: chat.at, kept: !!chat.keep[uid] };
};
const msgView = (chat, uid) => chat.msgs.slice(-100).map((m) => ({ id: m.id, text: m.text, t: m.t, mine: m.from === uid }));

function startChat(x, y) {
  const chat = { id: C.rid(10), a: x.uid, b: y.uid, at: now(), msgs: [], keep: {} };
  chats.set(chat.id, chat);
  inChat.set(x.uid, chat.id); inChat.set(y.uid, chat.id);
  recent.set(x.uid, { other: y.uid, t: now() }); recent.set(y.uid, { other: x.uid, t: now() });
  bump('random_chats');
  emit(x.uid, 'matched', { chat: view(chat, x.uid) });
  emit(y.uid, 'matched', { chat: view(chat, y.uid) });
  return chat;
}

function endChat(chat, by, reason = 'ended') {
  if (!chats.has(chat.id)) return;
  chats.delete(chat.id);
  for (const uid of [chat.a, chat.b]) {
    inChat.delete(uid);
    ended.set(uid, { chat, other: other(chat, uid), t: now() });
  }
  const o = other(chat, by);
  emit(o, 'rended', { chat: chat.id, reason });
}

function leaveEverything(uid) {
  dropFromQueue(uid);
  const cid = inChat.get(uid);
  if (cid) endChat(chats.get(cid), uid, 'left');
}

function join(uid, prefsIn) {
  const u = C.getUser(uid);
  leaveEverything(uid);
  const me = { uid, gender: u.gender, year: u.year, prefs: cleanPrefs(prefsIn), t: now() };
  const r = recent.get(uid);
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i];
    if (c.uid === uid || !isOnline(c.uid) || isBlocked(uid, c.uid)) continue;
    if (r && r.other === c.uid && now() - r.t < 120000) continue;
    if (!compatible(me, c)) continue;
    queue.splice(i, 1);
    return { status: 'matched', chat: view(startChat(c, me), uid) };
  }
  queue.push(me);
  return { status: 'waiting' };
}

route('GET', '/api/random/state', ({ user }) => {
  const cid = inChat.get(user.id);
  if (cid) { const chat = chats.get(cid); return { status: 'chat', chat: view(chat, user.id), msgs: msgView(chat, user.id) }; }
  if (queue.some((q) => q.uid === user.id)) return { status: 'waiting' };
  const e = ended.get(user.id);
  if (e && now() - e.t < 600000) return { status: 'idle', lastChat: e.chat.id };
  return { status: 'idle' };
});

route('POST', '/api/random/join', ({ user, body }) => {
  rl(user.id + ':rjoin', 40, 600000, 'You are skipping very fast. Take a short breather!');
  return join(user.id, body.prefs);
});

route('POST', '/api/random/cancel', ({ user }) => { leaveEverything(user.id); return { ok: true }; });

function mustChat(uid, id) {
  const chat = chats.get(inChat.get(uid));
  if (!chat || (id && chat.id !== id)) throw err(409, 'This chat has ended');
  return chat;
}

route('POST', '/api/random/send', ({ user, body }) => {
  rl(user.id + ':rmsg', 30, 60000, 'You are sending messages too fast');
  const chat = mustChat(user.id, body.chat);
  const text = checkText(body.text, { max: 600, uid: user.id });
  const m = { id: msgSeq++, from: user.id, text, t: now() };
  chat.msgs.push(m);
  if (chat.msgs.length > 200) chat.msgs.shift();
  bump('random_msgs');
  emit(other(chat, user.id), 'rmsg', { chat: chat.id, msg: { id: m.id, text, t: m.t, mine: false } });
  return { msg: { id: m.id, text, t: m.t, mine: true } };
});

route('POST', '/api/random/typing', ({ user, body }) => {
  const chat = chats.get(inChat.get(user.id));
  if (chat && rlSoft(user.id + ':rtype', 30, 30000)) emit(other(chat, user.id), 'rtyping', { chat: chat.id, on: !!body.on });
  return { ok: true };
});

route('POST', '/api/random/next', ({ user, body }) => {
  rl(user.id + ':rjoin', 40, 600000, 'You are skipping very fast. Take a short breather!');
  return join(user.id, body.prefs);
});

route('POST', '/api/random/end', ({ user }) => { leaveEverything(user.id); return { ok: true }; });

// "Keep chatting": only when BOTH people agree does a private conversation get created.
route('POST', '/api/random/keep', ({ user }) => {
  const chat = mustChat(user.id);
  const o = other(chat, user.id);
  if (isBlocked(user.id, o)) throw err(403, 'Not available');
  chat.keep[user.id] = true;
  if (chat.keep[o]) {
    const conv = require('./rooms').getOrCreateConv(user.id, o);
    emit(user.id, 'rkept', { chat: chat.id, conv: conv.id, partner: C.pubUser(C.getUser(o)) });
    emit(o, 'rkept', { chat: chat.id, conv: conv.id, partner: C.pubUser(C.getUser(user.id)) });
    return { kept: true, conv: conv.id };
  }
  emit(o, 'rkeep_req', { chat: chat.id });
  return { kept: false };
});

function findForReport(uid, id) {
  const c = chats.get(inChat.get(uid));
  if (c && (!id || c.id === id)) return { chat: c, o: other(c, uid) };
  const e = ended.get(uid);
  if (e && now() - e.t < 600000 && (!id || e.chat.id === id)) return { chat: e.chat, o: e.other };
  throw err(409, 'That chat is too old to report. Use the report button on content you can still see.');
}

route('POST', '/api/random/report', ({ user, body }) => {
  const { chat, o } = findForReport(user.id, body.chat);
  const evidence = JSON.stringify(chat.msgs.slice(-40).map((m) => ({ who: m.from === user.id ? 'reporter' : 'other', text: m.text, t: m.t })));
  const r = M.createReport(user.id, 'random', chat.id, body.reason, { targetUser: o, evidence });
  if (body.block) { run('INSERT OR IGNORE INTO blocks(blocker,blocked,created_at) VALUES(?,?,?)', user.id, o, now()); }
  if (chats.has(chat.id)) endChat(chat, user.id, 'ended');
  return r;
});

route('POST', '/api/random/block', ({ user, body }) => {
  const { chat, o } = findForReport(user.id, body.chat);
  run('INSERT OR IGNORE INTO blocks(blocker,blocked,created_at) VALUES(?,?,?)', user.id, o, now());
  if (chats.has(chat.id)) endChat(chat, user.id, 'ended');
  return { ok: true };
});

// called when someone blocks a user elsewhere in the app
function afterBlock(a, b) {
  const cid = inChat.get(a);
  if (cid && inChat.get(b) === cid) endChat(chats.get(cid), a, 'ended');
}

hooks.offline.push(leaveEverything);
setInterval(() => {
  const t = now();
  for (let i = queue.length - 1; i >= 0; i--) {
    if (t - queue[i].t > 600000 || !isOnline(queue[i].uid)) { emit(queue[i].uid, 'rqueue_timeout', {}); queue.splice(i, 1); }
  }
  for (const [k, e] of ended) if (t - e.t > 600000) ended.delete(k);
  for (const [k, r] of recent) if (t - r.t > 600000) recent.delete(k);
}, 30000).unref();

const stats = () => ({ activeChats: chats.size, waiting: queue.length });
module.exports = { afterBlock, stats, leaveEverything };
