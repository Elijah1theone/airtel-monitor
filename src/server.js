const fs = require('fs'), path = require('path'), crypto = require('crypto');
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
  if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
}
const express = require('express');
const store = require('./store'), monitor = require('./monitor'), notify = require('./notify'), mailer = require('./mailer');
const { T } = require('./template');

const PORT = Number(process.env.PORT || 3001);
const USER = process.env.ADMIN_USER || 'admin', PASS = process.env.ADMIN_PASS || '';
const HOST = process.env.HOST || (PASS ? '0.0.0.0' : '127.0.0.1');
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const parseEmails = v => { const l = notify.splitList(Array.isArray(v) ? v.join(',') : v); return l.every(e => EMAIL_RE.test(e)) ? [...new Set(l)] : null; };
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const eq = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.get('/healthz', wrap(async (req, res) => { await store.ping(); res.json({ ok: true }); }));
if (PASS) app.use((req, res, next) => {
  const [u, ...p] = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString().split(':');
  if (eq(u, USER) && eq(p.join(':'), PASS)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Airtel Monitor"').status(401).send('Login required');
});
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/state', wrap(async (req, res) => {
  const s = store.settings(), c = monitor.cfg();
  res.json({
    now: Date.now(), ...monitor.status(),
    connections: await store.connections(), billing: await store.getState('billing'), run: await store.getState('run'), auth: await store.getState('auth'),
    events: await store.events(40),
    settings: { alertTo: s.alertTo !== undefined ? s.alertTo : process.env.ALERT_TO || '', alertCc: s.alertCc !== undefined ? s.alertCc : process.env.ALERT_CC || '', intervalMin: c.intervalMin, remindDays: c.remindDays.join(',') },
    channels: { smtp: mailer.configured(), telegramToken: !!notify.tgToken(), telegramLinked: notify.telegramConfigured() },
  });
}));
app.post('/api/refresh', wrap(async (req, res) => {
  if (monitor.status().running) return res.status(409).json({ error: 'A check is already running' });
  monitor.runAll(true); res.json({ started: true });
}));
app.patch('/api/connections/:id', wrap(async (req, res) => {
  const f = {};
  if (typeof req.body.label === 'string') f.label = req.body.label.trim().slice(0, 80);
  if (typeof req.body.monitor === 'boolean') f.monitor = req.body.monitor;
  if (req.body.contacts !== undefined) { const l = parseEmails(req.body.contacts); if (!l) return res.status(400).json({ error: 'One of the contact emails is invalid' }); f.contacts = l; }
  if (!(await store.getConnection(req.params.id))) return res.status(404).json({ error: 'Unknown connection' });
  await store.updateConnection(req.params.id, f); res.json({ ok: true });
}));
app.put('/api/settings', wrap(async (req, res) => {
  const b = req.body, patch = {};
  if (b.alertTo !== undefined) { const l = parseEmails(b.alertTo); if (!l || !l.length) return res.status(400).json({ error: 'Alert-to needs at least one valid email' }); patch.alertTo = l.join(', '); }
  if (b.alertCc !== undefined) { const l = parseEmails(b.alertCc); if (!l) return res.status(400).json({ error: 'A CC email is invalid' }); patch.alertCc = l.join(', '); }
  if (b.intervalMin !== undefined) { const n = Number(b.intervalMin); if (!(n >= 15 && n <= 1440)) return res.status(400).json({ error: 'Interval must be 15–1440 minutes' }); patch.intervalMin = n; }
  if (b.remindDays !== undefined) { const l = String(b.remindDays).split(/[,\s]+/).filter(Boolean).map(Number); if (!l.length || l.some(n => !Number.isInteger(n) || n < 0 || n > 30)) return res.status(400).json({ error: 'Reminder days: whole numbers 0–30, e.g. 5,2,0' }); patch.remindDays = l.join(','); }
  await store.setSettings(patch); monitor.schedule(); res.json({ ok: true });
}));
let testBusy = false;
app.post('/api/test-email', wrap(async (req, res) => {
  const to = String(req.body.to || '').trim();
  if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'Enter a valid email address' });
  if (!mailer.configured()) return res.status(400).json({ error: 'SMTP is not configured in .env' });
  if (testBusy) return res.status(409).json({ error: 'A test email is already being sent' });
  testBusy = true;
  try {
    const ev = await notify.deliver({ kind: 'test', subject: '🧪 TEST – Airtel Monitor email works', ...T.test() }, { onlyTo: to });
    if (ev.email !== 'sent') return res.status(502).json({ error: ev.error || 'Send failed' });
    res.json({ ok: true, to });
  } finally { testBusy = false; }
}));
app.post('/api/telegram/link', wrap(async (req, res) => { try { res.json({ ok: true, ...(await notify.linkTelegram()) }); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.post('/api/test-telegram', wrap(async (req, res) => {
  if (!notify.telegramConfigured()) return res.status(400).json({ error: 'Telegram is not linked yet' });
  try { await notify.sendTelegram('🧪 <b>TEST</b>\nAirtel Monitor can reach you on Telegram.'); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: e.message }); }
}));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

(async () => {
  try { await store.init(); } catch (e) { console.error('Cannot reach MongoDB:', e.message); process.exit(1); }
  console.log('MongoDB OK');
  app.listen(PORT, HOST, () => {
    console.log(`Airtel Monitor on http://${HOST}:${PORT}  auth ${PASS ? 'ON' : 'OFF (localhost only)'}  SMTP ${mailer.configured() ? 'ready' : 'NOT set'}  Telegram ${notify.telegramConfigured() ? 'linked' : notify.tgToken() ? 'token set, not linked' : 'off'}`);
    monitor.start();
  });
  const bye = () => { store.close(); process.exit(0); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye);
})();
