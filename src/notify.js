// Delivery channels: email (SMTP) and Telegram. Every attempt is logged to the events collection.
const mailer = require('./mailer');
const store = require('./store');

const splitList = v => String(v || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
const uniq = list => { const seen = new Set(); return list.filter(e => { const k = e.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); };

function recipients(extraCc = []) {
  const s = store.settings();
  const to = splitList(s.alertTo !== undefined ? s.alertTo : process.env.ALERT_TO);
  const cc = splitList(s.alertCc !== undefined ? s.alertCc : process.env.ALERT_CC).concat(extraCc);
  const toL = new Set(to.map(x => x.toLowerCase()));
  return { to: uniq(to), cc: uniq(cc).filter(e => !toL.has(e.toLowerCase())) };
}

const tgToken = () => process.env.TELEGRAM_BOT_TOKEN || '';
const tgChat = () => store.settings().telegramChatId || process.env.TELEGRAM_CHAT_ID || '';
const telegramConfigured = () => !!(tgToken() && tgChat());

async function tgApi(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${tgToken()}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || 'Telegram error ' + r.status);
  return j.result;
}
async function sendTelegram(text) {
  if (!telegramConfigured()) return false;
  await tgApi('sendMessage', { chat_id: tgChat(), text, parse_mode: 'HTML', disable_web_page_preview: true });
  return true;
}
// After the user sends any message to the bot, find that chat and remember it.
async function linkTelegram() {
  if (!tgToken()) throw new Error('TELEGRAM_BOT_TOKEN is not set in .env');
  const ups = await tgApi('getUpdates', { limit: 20 });
  const msg = ups.map(u => u.message || u.channel_post || u.my_chat_member && { chat: u.my_chat_member.chat }).filter(Boolean).pop();
  if (!msg) throw new Error('No message found. Open your bot in Telegram, press Start / send "hi", then try again.');
  await store.setSettings({ telegramChatId: String(msg.chat.id) });
  return { chat: msg.chat.first_name || msg.chat.title || String(msg.chat.id) };
}

// payload = { kind, key, subject, text, html, tg, cc? }
async function deliver(p, { onlyTo } = {}) {
  const rec = onlyTo ? { to: [onlyTo], cc: [] } : recipients(p.cc || []);
  const ev = { kind: p.kind, key: p.key || '', subject: p.subject, to: rec.to, cc: rec.cc, email: 'skipped', telegram: 'skipped', error: '' };
  if (rec.to.length && mailer.configured()) {
    try { await mailer.send(rec.to.join(', '), p.subject, { text: p.text, html: p.html }, rec.cc.join(', ')); ev.email = 'sent'; }
    catch (e) { ev.email = 'failed'; ev.error += 'email: ' + e.message.slice(0, 120) + ' '; }
  }
  if (!onlyTo && p.tg && telegramConfigured()) {
    try { await sendTelegram(p.tg); ev.telegram = 'sent'; } catch (e) { ev.telegram = 'failed'; ev.error += 'telegram: ' + e.message.slice(0, 120); }
  }
  await store.addEvent(ev);
  return ev;
}
module.exports = { deliver, recipients, splitList, sendTelegram, linkTelegram, telegramConfigured, tgToken };
