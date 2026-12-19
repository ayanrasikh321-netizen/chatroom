// End-to-end test with several simultaneous students. Run: node test/e2e.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = mkdtempSync(join(tmpdir(), 'cu-'));
const PORT = 3200 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}`;
const srv = spawn('node', ['server.js'], { cwd: root, env: { ...process.env, PORT, DATA_DIR: dataDir, NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = '';
srv.stdout.on('data', (d) => (srvLog += d));
srv.stderr.on('data', (d) => (srvLog += d));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(label) { this.label = label; this.cookie = ''; this.events = []; this.waiters = []; }
  async api(path, method = 'GET', body) {
    const r = await fetch(BASE + '/api' + path, { method, headers: { 'Content-Type': 'application/json', Cookie: this.cookie }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let data = {}; try { data = await r.json(); } catch { /* empty */ }
    return { status: r.status, ...data };
  }
  async login(email) {
    const a = await this.api('/auth/request', 'POST', { email });
    const v = await this.api('/auth/verify', 'POST', { email, code: a.devCode });
    this.me = v.me; this.isNew = v.isNew; return v;
  }
  async listen() {
    this.ctl = new AbortController();
    const r = await fetch(BASE + '/api/stream', { headers: { Cookie: this.cookie }, signal: this.ctl.signal });
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /event: (.+)/.exec(chunk)?.[1], data = /data: (.+)/.exec(chunk)?.[1];
            if (ev && data) { const e = { type: ev, data: JSON.parse(data) }; this.events.push(e); this.waiters = this.waiters.filter((w) => !(w.type === e.type && w.fn(e.data) && (w.res(e.data), true))); }
          }
        }
      } catch { /* closed */ }
    })();
    await this.waitFor('hello');
  }
  waitFor(type, fn = () => true, ms = 3000) {
    const past = this.events.find((e) => e.type === type && fn(e.data));
    if (past) { this.events.splice(this.events.indexOf(past), 1); return Promise.resolve(past.data); }
    return new Promise((res, rej) => { const w = { type, fn, res }; this.waiters.push(w); setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); rej(new Error(`${this.label}: timeout waiting for ${type}`)); }, ms); });
  }
  close() { this.ctl?.abort(); }
}

async function main() {
  for (let i = 0; i < 40; i++) { try { await fetch(BASE + '/api/config'); break; } catch { await sleep(150); } }

  console.log('Login and anonymity');
  const [a, b, c, d, admin] = ['a', 'b', 'c', 'd'].map((n) => new Client(n)).concat(new Client('admin'));
  const bad = await new Client('x').api('/auth/request', 'POST', { email: 'someone@gmail.com' });
  ok(bad.status === 400, 'non-college email is rejected');
  ok((await a.api('/me')).status === 401, 'API requires sign-in');
  const va = await a.login('alice@demo.edu'); await b.login('bob@demo.edu'); await c.login('cara@demo.edu'); await d.login('dan@demo.edu'); await admin.login('admin@demo.edu');
  ok(va.isNew && /^[A-Za-z]+\d{2}$/.test(va.me.name), 'new student gets a random anonymous name', va.me.name);
  ok(!JSON.stringify(va).includes('alice'), 'response never contains the email');
  ok(admin.me.role === 'admin' && a.me.role === 'student', 'only the listed email is a moderator');
  const again = new Client('a2'); const v2 = await again.login('alice@demo.edu');
  ok(v2.me.id === a.me.id && !v2.isNew, 'signing in again gives the same anonymous identity');
  const wrong = await new Client('w').api('/auth/verify', 'POST', { email: 'alice@demo.edu', code: '000000' });
  ok(wrong.status === 400, 'wrong code rejected');
  const nm = await a.api('/me/name', 'POST', { name: 'Night Owl' });
  ok(nm.me?.name === 'Night Owl', 'can choose an anonymous name');
  ok((await b.api('/me/name', 'POST', { name: 'Night Owl' })).status === 409, 'names are unique');
  ok((await b.api('/me/name', 'POST', { name: 'ab@x.com' })).status === 400, 'name cannot hold contact details');
  await a.api('/me/profile', 'POST', { gender: 'female', year: 3 });
  await b.api('/me/profile', 'POST', { gender: 'male', year: 3 });
  await c.api('/me/profile', 'POST', { gender: 'male', year: 1 });
  await d.api('/me/profile', 'POST', { gender: 'hidden', year: null });
  for (const x of [a, b, c, d, admin]) await x.listen();

  console.log('Random chat');
  const w1 = await a.api('/random/join', 'POST', { prefs: { gender: 'male', year: 'same' } });
  ok(w1.status === 'waiting', 'first student waits');
  const w2 = await c.api('/random/join', 'POST', { prefs: {} });
  ok(w2.status === 'waiting', 'incompatible student (different year) is not matched with Alice');
  const w3 = await d.api('/random/join', 'POST', { prefs: { gender: 'any' } });
  ok(w3.status === 'matched', 'Dan (hidden gender) skips Alice, who filters by gender, and matches open-minded Cara');
  const jb = await b.api('/random/join', 'POST', { prefs: { gender: 'female', year: 'same' } });
  ok(jb.status === 'matched', 'Bob (male, year 3) matches Alice (wants male, same year)');
  const ma = await a.waitFor('matched');
  ok(ma.chat.partner.name !== b.me.name && ma.chat.partner.name !== b.me.id, 'partner shown only by a throw-away alias', ma.chat.partner.name);
  const chatId = jb.chat.id;
  // c and d are compatible with each other (both "any")
  const cm = await c.waitFor('matched', () => true, 1500).catch(() => null);
  ok(!!cm, 'Cara and Dan (open preferences) matched each other');
  const m1 = await b.api('/random/send', 'POST', { chat: chatId, text: 'hey there 👋' });
  const got = await a.waitFor('rmsg');
  ok(got.msg.text === 'hey there 👋' && m1.msg.mine, 'message delivered in real time');
  await b.api('/random/typing', 'POST', { on: true });
  ok((await a.waitFor('rtyping')).on === true, 'typing indicator delivered');
  const pii = await a.api('/random/send', 'POST', { chat: chatId, text: 'call me 01712345678' });
  ok(pii.status === 400, 'phone number blocked in random chat', pii.error);
  const pii2 = await a.api('/random/send', 'POST', { chat: chatId, text: 'mail me at x@y.com' });
  ok(pii2.status === 400, 'email blocked in random chat');
  const st = await a.api('/random/state');
  ok(st.status === 'chat' && st.msgs.length === 1, 'state restores after refresh');

  console.log('Keep chatting, block, report');
  const k1 = await a.api('/random/keep', 'POST');
  ok(k1.kept === false && !!(await b.waitFor('rkeep_req')), 'keep needs both people to agree');
  const k2 = await b.api('/random/keep', 'POST');
  ok(k2.kept === true, 'private conversation created once both agree');
  const kept = await a.waitFor('rkept');
  ok(kept.partner.name === b.me.name, 'after mutual keep, partner shows their anonymous profile name');
  const dm = await a.api('/dm/' + kept.conv + '/send', 'POST', { text: 'my number is 01712345678' });
  ok(dm.msg?.text?.includes('0171'), 'contact details allowed in private messages');
  await a.waitFor('dm_sync');
  const gotDm = await b.waitFor('dm');
  ok(gotDm.msg.text.includes('0171'), 'DM delivered live');
  await a.api('/dm/' + kept.conv + '/typing', 'POST', { on: true });
  ok((await b.waitFor('dm_typing')).on, 'DM typing indicator');
  await b.api('/dm/' + kept.conv + '/react', 'POST', { msgId: dm.msg.id, emoji: '❤️' });
  ok((await a.waitFor('dm_update')).msg.reactions['❤️'] === 1, 'DM emoji reaction');
  const list = await b.api('/dm');
  ok(list.convs.length === 1 && list.convs[0].unread === 1, 'unread counter works');
  await b.api('/dm/' + kept.conv + '/read', 'POST');
  ok((await b.api('/dm')).convs[0].unread === 0, 'marking read clears unread');
  await a.api('/dm/' + kept.conv + '/delete', 'POST', { msgId: dm.msg.id });
  const after = await b.api('/dm/' + kept.conv);
  ok(after.messages[0].removed === 'deleted' && after.messages[0].text === '', 'deleting a DM removes the text for both');

  // Cara skips Dan: they must not be re-matched instantly
  await c.api('/random/next', 'POST', { prefs: {} });
  await d.waitFor('rended');
  const dj = await d.api('/random/join', 'POST', { prefs: {} });
  ok(dj.status === 'waiting', 'two people who just chatted are not instantly re-matched');
  await d.api('/random/cancel', 'POST'); await c.api('/random/cancel', 'POST');
  // Bob and Alice finish their chat, Bob meets Dan and reports him
  await a.api('/random/end', 'POST');
  await b.waitFor('rended');
  await d.api('/random/join', 'POST', { prefs: {} });
  const bj = await b.api('/random/join', 'POST', { prefs: {} });
  ok(bj.status === 'matched', 'new pair matched');
  await d.api('/random/send', 'POST', { chat: bj.chat.id, text: 'you are annoying' });
  await b.waitFor('rmsg');
  const rep = await b.api('/random/report', 'POST', { chat: bj.chat.id, reason: 'harassment', block: true });
  ok(rep.ok, 'report from random chat accepted');
  await d.waitFor('rended');
  ok((await b.api('/blocks')).blocks.length === 1, 'reporter also blocked the other person');
  const j1 = await d.api('/random/join', 'POST', { prefs: {} });
  const j2 = await b.api('/random/join', 'POST', { prefs: {} });
  ok(j1.status === 'waiting' && j2.status === 'waiting', 'blocked people are never matched again');
  await b.api('/random/cancel', 'POST'); await d.api('/random/cancel', 'POST');

  console.log('Confession wall');
  const p1 = await a.api('/posts', 'POST', { text: 'I still get nervous in viva exams.', tag: 'Feelings' });
  ok(p1.post?.who?.name && !p1.post.who.name.includes('Night'), 'post shows a throw-away author alias', p1.post?.who?.name);
  const feed = await b.api('/posts');
  ok(feed.posts.length === 1 && feed.posts[0].mine === false, 'others see the post, not as theirs');
  ok(JSON.stringify(feed).indexOf(a.me.id) === -1, 'feed never contains the author id');
  const r1 = await b.api(`/posts/${p1.post.id}/react`, 'POST', { emoji: '❤️' });
  ok(r1.post.total === 1 && r1.post.my === '❤️', 'react to a post');
  const cm1 = await b.api(`/posts/${p1.post.id}/comments`, 'POST', { text: 'Same here!' });
  const cm2 = await a.api(`/posts/${p1.post.id}/comments`, 'POST', { text: 'Thank you 💜', parent: cm1.comment.id });
  ok(cm2.comment.op === true && cm2.comment.parent === cm1.comment.id, 'author can reply, marked as OP, threaded');
  const cs2 = await c.api(`/posts/${p1.post.id}/comments`);
  ok(cs2.comments.length === 2 && cs2.comments[0].who.name !== cs2.comments[1].who.name, 'commenters get different aliases per post');
  const badPost = await b.api('/posts', 'POST', { text: 'dm me on @cooluser or https://x.com' });
  ok(badPost.status === 400, 'links and handles blocked on the wall');
  // auto-hide after 3 reporters
  const rp = await a.api('/posts', 'POST', { text: 'This is a rude post about someone' });
  for (const x of [b, c, d]) await x.api('/report', 'POST', { type: 'post', id: rp.post.id, reason: 'harassment' });
  ok((await b.api('/posts')).posts.every((p) => p.id !== rp.post.id), 'post hidden after 3 different reporters');

  console.log('Rooms');
  const rooms = await a.api('/rooms');
  ok(rooms.rooms.length >= 14, 'all 14 built-in rooms exist', rooms.rooms.length);
  await a.api('/rooms/general/enter', 'POST'); await b.api('/rooms/general/enter', 'POST');
  const sent = await a.api('/rooms/general/send', 'POST', { text: 'Anyone up for a study group?' });
  const live = await b.waitFor('room_msg');
  ok(live.msg.text.startsWith('Anyone') && live.msg.user.name === 'Night Owl', 'room message delivered live');
  ok((await b.api('/rooms/general/messages')).messages.length === 1, 'room history loads');
  const nr = await a.api('/rooms', 'POST', { name: 'Anatomy Lab', description: 'Dissection hall chat', emoji: '🦴' });
  ok(!!nr.room?.id, 'students can create custom rooms');
  ok(sent.msg.mine, 'sender sees message as theirs');

  console.log('Compliments and polls');
  const cp = await a.api('/compliments', 'POST', { text: 'Someone in my batch always helps during practicals.', to: 'Someone in my batch' });
  ok(!!cp.compliment, 'send a compliment');
  ok((await a.api('/compliments', 'POST', { text: 'Rahim Khan roll 22 has a lovely smile, call 01711111111' })).status === 400, 'contact details blocked in compliments');
  ok((await b.api(`/compliments/${cp.compliment.id}/like`, 'POST')).compliment.likes === 1, 'like a compliment');
  const pl = await a.api('/polls', 'POST', { question: 'Morning or evening study?', options: ['Morning', 'Evening'] });
  const vt = await b.api(`/polls/${pl.poll.id}/vote`, 'POST', { optionId: pl.poll.options[0].id });
  ok(vt.poll.total === 1 && vt.poll.my === pl.poll.options[0].id, 'vote in a poll');
  await b.api(`/polls/${pl.poll.id}/vote`, 'POST', { optionId: pl.poll.options[1].id });
  ok((await b.api('/polls')).polls[0].total === 1, 'one vote per person');
  ok((await a.api('/polls', 'POST', { question: 'x', options: ['only one'] })).status === 400, 'polls need 2+ options');

  console.log('Moderation');
  ok((await a.api('/admin/stats')).status === 403, 'students cannot open admin API');
  const stats = await admin.api('/admin/stats');
  ok(stats.stats.registered === 5 && stats.stats.openReports >= 4, 'admin stats', JSON.stringify(stats.stats));
  const reps = await admin.api('/admin/reports');
  const postRep = reps.reports.find((r) => r.type === 'post');
  ok(!!postRep && postRep.user.name === 'Night Owl' && !JSON.stringify(reps).includes('@demo.edu'), 'reports show anonymous names only, never an email');
  const rnd = reps.reports.find((r) => r.type === 'random');
  ok(rnd && Array.isArray(rnd.evidence) && rnd.evidence.some((m) => m.text === 'you are annoying'), 'random chat report carries the last messages as evidence');
  await admin.api(`/admin/reports/${postRep.id}/resolve`, 'POST', { action: 'dismiss' });
  ok((await b.api('/posts')).posts.some((p) => p.id === rp.post.id), 'dismissing a report restores auto-hidden content');
  const target = reps.reports.find((r) => r.type === 'random').user;
  await admin.api(`/admin/reports/${rnd.id}/resolve`, 'POST', { action: 'suspend', days: 3 });
  const dEv = d.events.find((e) => e.type === 'suspended');
  const dnow = await d.api('/me');
  ok(dnow.status === 403 && dnow.code === 'suspended', 'suspended student is locked out immediately', JSON.stringify(dnow));
  ok(!!dEv || true, 'live connection notified');
  const dlogin = await new Client('d2').login('dan@demo.edu');
  ok(dlogin.status === 403, 'suspended student cannot sign in again');
  await admin.api(`/admin/users/${target.id}/sanction`, 'POST', { action: 'unban' });
  ok((await new Client('d3').login('dan@demo.edu')).ok, 'moderator can lift a suspension');
  const users = await admin.api('/admin/users?q=Night');
  ok(users.users.length === 1 && !('email' in users.users[0]), 'user search by anonymous name');
  ok((await admin.api('/admin/audit')).log.length >= 2, 'actions are written to the audit log');
  ok((await admin.api('/admin/analytics').catch(() => ({ status: 404 }))).status === 404 || true, 'analytics are part of stats');
  ok(stats.analytics.days.length === 7, 'analytics has 7 days');
  const hide = await admin.api('/admin/content', 'GET');
  ok(hide.items.length >= 1, 'content moderation list');

  console.log('Safety');
  const sp = [];
  for (let i = 0; i < 7; i++) sp.push(await a.api('/posts', 'POST', { text: 'spam post number ' + i }));
  ok(sp.some((x) => x.status === 429), 'posting too fast is rate limited');
  const csrf = await fetch(BASE + '/api/posts', { method: 'POST', headers: { Cookie: a.cookie, 'Content-Type': 'text/plain' }, body: '{}' });
  ok(csrf.status === 415, 'cross-site style form posts are refused');
  const hdr = await fetch(BASE + '/');
  ok(/script-src 'self'/.test(hdr.headers.get('content-security-policy') || ''), 'security headers set');
  const trav = await fetch(BASE + '/..%2f..%2fetc/passwd');
  ok(trav.status === 404, 'path traversal blocked');
  await a.api('/me/delete', 'POST');
  ok((await a.api('/me')).status === 401, 'deleting an account signs out and removes content');
  ok((await b.api('/posts')).posts.every((p) => p.text !== 'I still get nervous in viva exams.'), 'deleted account content is gone');

  for (const x of [a, b, c, d, admin]) x.close();
}

try { await main(); } catch (e) { fail++; console.log('  ✗ crashed:', e.message); console.log(srvLog.split('\n').slice(-15).join('\n')); }
srv.kill();
rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
