'use strict';
// Confession wall, anonymous compliments, polls and the home feed.
const C = require('./core');
const { get, all, run, now, err, route, rl, checkText, aliasFor, bump, blockedSql, broadcast, onlineCount } = C;

const EMOJIS = ['❤️', '😂', '😮', '😢', '🔥', '👏'];
const TAGS = ['Confession', 'Feelings', 'Relationships', 'Funny', 'Question', 'Opinion', 'College'];

// ---------- confessions ----------
function postViews(rows, uid) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id).join(',');
  const byPost = {};
  for (const r of all(`SELECT post_id, emoji, COUNT(*) AS n FROM post_reactions WHERE post_id IN (${ids}) GROUP BY post_id, emoji`)) (byPost[r.post_id] ||= {})[r.emoji] = r.n;
  const mine = {};
  for (const r of all(`SELECT post_id, emoji FROM post_reactions WHERE user_id=? AND post_id IN (${ids})`, uid)) mine[r.post_id] = r.emoji;
  return rows.map((p) => {
    const al = aliasFor(p.author, 'post:' + p.id);
    const reactions = byPost[p.id] || {};
    return { id: p.id, text: p.body, tag: p.tag, t: p.created_at, who: al, reactions, total: Object.values(reactions).reduce((a, b) => a + b, 0), comments: p.comments, my: mine[p.id] || null, mine: p.author === uid };
  });
}
const POST_SQL = `SELECT p.*, (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.hidden=0) AS comments,
  (SELECT COUNT(*) FROM post_reactions r WHERE r.post_id=p.id) AS likes FROM posts p WHERE p.hidden=0 AND`;

route('GET', '/api/posts', ({ user, query }) => {
  const off = Math.max(0, +query.offset || 0);
  const top = query.sort === 'top';
  const rows = all(`${POST_SQL} ${blockedSql('p.author')} ${top ? 'AND p.created_at>' + (now() - 7 * 86400000) : ''} ORDER BY ${top ? 'likes DESC, p.created_at DESC' : 'p.id DESC'} LIMIT 15 OFFSET ?`, user.id, user.id, off);
  return { posts: postViews(rows, user.id), tags: TAGS, emojis: EMOJIS };
});

route('POST', '/api/posts', ({ user, body }) => {
  rl(user.id + ':post', 5, 3600000, 'You can share up to 5 posts per hour');
  const text = checkText(body.text, { max: 2000, what: 'Your post', uid: user.id });
  const tag = TAGS.includes(body.tag) ? body.tag : 'Confession';
  const info = run('INSERT INTO posts(author,body,tag,created_at) VALUES(?,?,?,?)', user.id, text, tag, now());
  bump('posts');
  broadcast('post_new', { by: user.id });
  const row = get(`${POST_SQL} p.id=?`, Number(info.lastInsertRowid));
  return { post: postViews([row], user.id)[0] };
});

route('POST', '/api/posts/:id/react', ({ user, params, body }) => {
  const p = get('SELECT id FROM posts WHERE id=? AND hidden=0', +params.id);
  if (!p) throw err(404, 'Post not found');
  rl(user.id + ':react', 60, 60000);
  if (EMOJIS.includes(body.emoji)) run('INSERT INTO post_reactions(post_id,user_id,emoji) VALUES(?,?,?) ON CONFLICT(post_id,user_id) DO UPDATE SET emoji=excluded.emoji', p.id, user.id, body.emoji);
  else run('DELETE FROM post_reactions WHERE post_id=? AND user_id=?', p.id, user.id);
  return { post: postViews([get(`${POST_SQL} p.id=?`, p.id)], user.id)[0] };
});

route('POST', '/api/posts/:id/delete', ({ user, params }) => {
  const info = run('DELETE FROM posts WHERE id=? AND author=?', +params.id, user.id);
  if (!info.changes) throw err(404, 'Post not found');
  run('DELETE FROM comments WHERE post_id=?', +params.id);
  run('DELETE FROM post_reactions WHERE post_id=?', +params.id);
  return { ok: true };
});

route('GET', '/api/posts/:id/comments', ({ user, params }) => {
  const p = get('SELECT id, author FROM posts WHERE id=? AND hidden=0', +params.id);
  if (!p) throw err(404, 'Post not found');
  const rows = all(`SELECT * FROM comments WHERE post_id=? AND hidden=0 AND ${blockedSql('author')} ORDER BY id`, p.id, user.id, user.id);
  return {
    comments: rows.map((c) => ({ id: c.id, parent: c.parent_id, text: c.body, t: c.created_at, who: aliasFor(c.author, 'post:' + p.id), op: c.author === p.author, mine: c.author === user.id })),
  };
});

route('POST', '/api/posts/:id/comments', ({ user, params, body }) => {
  const p = get('SELECT id FROM posts WHERE id=? AND hidden=0', +params.id);
  if (!p) throw err(404, 'Post not found');
  rl(user.id + ':comment', 15, 600000, 'You are commenting very fast');
  const text = checkText(body.text, { max: 500, what: 'Your comment', uid: user.id });
  let parent = null;
  if (body.parent) {
    const pc = get('SELECT id, parent_id FROM comments WHERE id=? AND post_id=? AND hidden=0', +body.parent, p.id);
    if (!pc) throw err(404, 'Comment not found');
    parent = pc.parent_id || pc.id; // replies stay one level deep
  }
  const info = run('INSERT INTO comments(post_id,parent_id,author,body,created_at) VALUES(?,?,?,?,?)', p.id, parent, user.id, text, now());
  bump('comments');
  const c = get('SELECT * FROM comments WHERE id=?', Number(info.lastInsertRowid));
  const post = get('SELECT author FROM posts WHERE id=?', p.id);
  return { comment: { id: c.id, parent: c.parent_id, text, t: c.created_at, who: aliasFor(user.id, 'post:' + p.id), op: post.author === user.id, mine: true } };
});

route('POST', '/api/comments/:id/delete', ({ user, params }) => {
  const info = run('DELETE FROM comments WHERE id=? AND author=?', +params.id, user.id);
  if (!info.changes) throw err(404, 'Comment not found');
  run('DELETE FROM comments WHERE parent_id=?', +params.id);
  return { ok: true };
});

// ---------- compliments ----------
const TO = ['Everyone', 'Someone in my batch', 'A senior', 'A junior', 'A teacher or mentor', 'A friend', 'This whole community'];
const cView = (c, uid) => ({
  id: c.id, to: c.to_label, text: c.body, t: c.created_at,
  likes: get('SELECT COUNT(*) AS n FROM compliment_likes WHERE cid=?', c.id).n,
  liked: !!get('SELECT 1 FROM compliment_likes WHERE cid=? AND user_id=?', c.id, uid), mine: c.author === uid,
});

route('GET', '/api/compliments', ({ user, query }) => ({
  compliments: all(`SELECT * FROM compliments WHERE hidden=0 AND ${blockedSql('author')} ORDER BY id DESC LIMIT 20 OFFSET ?`, user.id, user.id, Math.max(0, +query.offset || 0)).map((c) => cView(c, user.id)),
  to: TO,
}));
route('POST', '/api/compliments', ({ user, body }) => {
  rl(user.id + ':compliment', 5, 86400000, 'You can send up to 5 compliments per day');
  const text = checkText(body.text, { max: 300, what: 'Your compliment', uid: user.id });
  const to = TO.includes(body.to) ? body.to : TO[0];
  const info = run('INSERT INTO compliments(author,to_label,body,created_at) VALUES(?,?,?,?)', user.id, to, text, now());
  bump('compliments');
  return { compliment: cView(get('SELECT * FROM compliments WHERE id=?', Number(info.lastInsertRowid)), user.id) };
});
route('POST', '/api/compliments/:id/like', ({ user, params }) => {
  const c = get('SELECT * FROM compliments WHERE id=? AND hidden=0', +params.id);
  if (!c) throw err(404, 'Not found');
  rl(user.id + ':react', 60, 60000);
  if (get('SELECT 1 FROM compliment_likes WHERE cid=? AND user_id=?', c.id, user.id)) run('DELETE FROM compliment_likes WHERE cid=? AND user_id=?', c.id, user.id);
  else run('INSERT INTO compliment_likes(cid,user_id) VALUES(?,?)', c.id, user.id);
  return { compliment: cView(c, user.id) };
});
route('POST', '/api/compliments/:id/delete', ({ user, params }) => {
  if (!run('DELETE FROM compliments WHERE id=? AND author=?', +params.id, user.id).changes) throw err(404, 'Not found');
  return { ok: true };
});

// ---------- polls ----------
function pollView(p, uid) {
  const opts = all('SELECT o.id, o.text, (SELECT COUNT(*) FROM poll_votes v WHERE v.option_id=o.id) AS votes FROM poll_options o WHERE o.poll_id=? ORDER BY o.id', p.id);
  const my = get('SELECT option_id FROM poll_votes WHERE poll_id=? AND user_id=?', p.id, uid)?.option_id || null;
  return { id: p.id, question: p.question, t: p.created_at, options: opts, my, total: opts.reduce((a, o) => a + o.votes, 0), mine: p.author === uid };
}
route('GET', '/api/polls', ({ user, query }) => ({
  polls: all(`SELECT * FROM polls WHERE hidden=0 AND ${blockedSql('author')} ORDER BY id DESC LIMIT 15 OFFSET ?`, user.id, user.id, Math.max(0, +query.offset || 0)).map((p) => pollView(p, user.id)),
}));
route('POST', '/api/polls', ({ user, body }) => {
  rl(user.id + ':poll', 3, 86400000, 'You can create up to 3 polls per day');
  const q = checkText(body.question, { max: 200, what: 'The question', uid: user.id });
  const opts = (Array.isArray(body.options) ? body.options : []).map((o) => String(o || '').trim()).filter(Boolean).slice(0, 6);
  if (opts.length < 2) throw err(400, 'Add at least 2 options');
  const clean = opts.map((o) => checkText(o, { max: 80, what: 'An option' }));
  const info = run('INSERT INTO polls(author,question,created_at) VALUES(?,?,?)', user.id, q, now());
  const id = Number(info.lastInsertRowid);
  for (const o of clean) run('INSERT INTO poll_options(poll_id,text) VALUES(?,?)', id, o);
  bump('polls');
  return { poll: pollView(get('SELECT * FROM polls WHERE id=?', id), user.id) };
});
route('POST', '/api/polls/:id/vote', ({ user, params, body }) => {
  const p = get('SELECT * FROM polls WHERE id=? AND hidden=0', +params.id);
  if (!p) throw err(404, 'Poll not found');
  const o = get('SELECT id FROM poll_options WHERE id=? AND poll_id=?', +body.optionId, p.id);
  if (!o) throw err(400, 'Pick one of the options');
  rl(user.id + ':vote', 60, 60000);
  run('INSERT OR IGNORE INTO poll_votes(poll_id,user_id,option_id) VALUES(?,?,?)', p.id, user.id, o.id);
  return { poll: pollView(p, user.id) };
});
route('POST', '/api/polls/:id/delete', ({ user, params }) => {
  if (!run('DELETE FROM polls WHERE id=? AND author=?', +params.id, user.id).changes) throw err(404, 'Not found');
  run('DELETE FROM poll_options WHERE poll_id=?', +params.id);
  run('DELETE FROM poll_votes WHERE poll_id=?', +params.id);
  return { ok: true };
});

// ---------- home ----------
route('GET', '/api/home', ({ user }) => {
  const posts = all(`${POST_SQL} ${blockedSql('p.author')} AND p.created_at>? ORDER BY likes DESC, p.created_at DESC LIMIT 3`, user.id, user.id, now() - 3 * 86400000);
  const poll = get(`SELECT * FROM polls WHERE hidden=0 AND ${blockedSql('author')} ORDER BY id DESC LIMIT 1`, user.id, user.id);
  const comp = get(`SELECT * FROM compliments WHERE hidden=0 AND ${blockedSql('author')} ORDER BY id DESC LIMIT 1`, user.id, user.id);
  return {
    online: onlineCount(),
    posts: postViews(posts, user.id),
    poll: poll ? pollView(poll, user.id) : null,
    compliment: comp ? cView(comp, user.id) : null,
    emojis: EMOJIS,
  };
});

module.exports = { EMOJIS };
