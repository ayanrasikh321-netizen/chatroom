// Browser test: two phones chat with each other. Run: node test/ui.cjs  (needs Playwright)
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const { spawn } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path');
const PORT = 3900 + Math.floor(Math.random() * 90);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuui-'));
const out = process.env.SHOTS || '/tmp/shots'; fs.mkdirSync(out, { recursive: true });
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT, DATA_DIR: dir }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const errors = [];
const ok = (c, n) => { console.log(c ? '  ✓' : '  ✗', n); if (!c) bad++; };
(async () => {
  await sleep(1200);
  const browser = await chromium.launch();
  const mk = async (email) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(email + ': ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(email + ' console: ' + m.text()); });
    await p.goto(`http://localhost:${PORT}/`);
    await p.fill('input[type=email]', email);
    await p.click('text=Send my code');
    await p.waitForSelector('.devcode:not(.hidden)');
    const code = (await p.textContent('.devcode')).match(/\d{6}/)[0];
    await p.fill('input[inputmode=numeric]', code);
    await p.click('button:has-text("Enter")');
    return p;
  };
  const a = await mk('amina@demo.edu'), b = await mk('bilal@demo.edu');
  await a.waitForSelector('text=Community rules'); await a.screenshot({ path: out + '/1-onboarding.png' });
  for (const p of [a, b]) { await p.check('input[type=checkbox]'); await p.click('text=Enter Campus Unfiltered'); await p.waitForSelector('.tabs'); }
  await sleep(400); await a.screenshot({ path: out + '/2-home.png' });
  ok(await a.isVisible('.quick'), 'home loads');
  // confession
  await a.click('#tab-confessions'); await a.fill('textarea', 'Anatomy lab still gives me nightmares but I love it.'); await a.click('text=Post anonymously'); await a.waitForSelector('.post');
  await a.click('.react >> nth=0'); await sleep(300); await a.screenshot({ path: out + '/3-confessions.png' });
  ok((await a.textContent('.post')).includes('Anatomy lab'), 'confession posted');
  // random chat between two phones
  await a.click('#tab-random'); await b.click('#tab-random');
  await a.screenshot({ path: out + '/4-random-idle.png' });
  await a.click('text=Start chatting'); await a.waitForSelector('.orb'); await a.screenshot({ path: out + '/5-waiting.png' });
  await b.click('text=Start chatting');
  await a.waitForSelector('.msgs'); await b.waitForSelector('.msgs');
  ok(true, 'both phones matched');
  await a.fill('.composer textarea', 'hi! which year are you?'); await a.press('.composer textarea', 'Enter');
  await b.waitForSelector('.msg.them');
  await b.fill('.composer textarea', 'third year 🙂'); await b.type('.composer textarea', ' you?');
  await sleep(500); await a.screenshot({ path: out + '/6-typing.png' });
  ok(await a.isVisible('.typing'), 'typing indicator shows');
  await b.press('.composer textarea', 'Enter'); await a.waitForSelector('.msg.them');
  await a.fill('.composer textarea', 'mail me x@y.com'); await a.press('.composer textarea', 'Enter'); await a.waitForSelector('.toast.err');
  ok(true, 'contact info blocked with a friendly toast');
  await a.screenshot({ path: out + '/7-chat.png' });
  // keep -> messages
  await a.click('text=Keep'); await b.click('text=Keep'); await a.waitForSelector('text=Saved to Messages');
  await a.click('.banner >> text=Open'); await a.waitForSelector('.chead >> text=Anonymous'); await sleep(300);
  await a.fill('.composer textarea', 'nice to meet you'); await a.press('.composer textarea', 'Enter');
  await b.click('#tab-messages'); await b.waitForSelector('.item'); await b.screenshot({ path: out + '/8-messages.png' });
  ok(await b.isVisible('.unread'), 'unread badge on the other phone');
  // rooms
  await a.click('#tab-rooms'); await a.waitForSelector('.room'); await a.screenshot({ path: out + '/9-rooms.png' });
  await a.click('text=Mental Wellness'); await a.waitForSelector('.banner.warn'); await a.fill('.composer textarea', 'Anyone else stressed about exams?'); await a.press('.composer textarea', 'Enter'); await sleep(300);
  await a.screenshot({ path: out + '/10-room.png' });
  // polls + compliments + profile
  await a.goto(`http://localhost:${PORT}/#/polls`); await a.waitForSelector('text=New poll'); await a.screenshot({ path: out + '/11-polls.png' });
  await a.goto(`http://localhost:${PORT}/#/profile`); await a.waitForSelector('text=Private matching'); await a.screenshot({ path: out + '/12-profile.png' });
  // admin
  const m = await mk('admin@demo.edu'); await m.waitForSelector('text=Community rules'); await m.check('input[type=checkbox]'); await m.click('text=Enter Campus Unfiltered'); await m.waitForSelector('.tabs');
  await m.goto(`http://localhost:${PORT}/#/admin`); await m.waitForSelector('.stat'); await sleep(300); await m.screenshot({ path: out + '/13-admin.png' });
  ok(await m.isVisible('text=students'), 'moderator dashboard opens');
  await m.click('text=Reports'); await sleep(300);
  ok(errors.length === 0, 'no browser errors ' + errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('  ✗ crashed:', e.message.split('\n')[0]); bad++; }).finally(() => { srv.kill(); console.log(bad ? 'FAILED' : 'UI OK'); process.exit(bad ? 1 : 0); });
