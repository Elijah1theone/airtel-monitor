const store = require('./store');
const notify = require('./notify');
const { scrapeAll } = require('./scraper');
const { T, short } = require('./template');

let running = false, phase = '', timer = null;
const esc = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const nowIso = () => new Date().toISOString();
const ymd = d => d.toISOString().slice(0, 10);
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

function cfg() {
  const s = store.settings();
  const intervalMin = Math.max(15, Number(s.intervalMin || process.env.CHECK_INTERVAL_MIN || 180));
  const remindDays = String(s.remindDays !== undefined ? s.remindDays : (process.env.REMIND_DAYS || '5,2,0')).split(/[,\s]+/).map(Number).filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => b - a);
  return { intervalMin, remindDays: remindDays.length ? remindDays : [5, 2, 0] };
}

// Send once per key. Returns true if sent now.
async function once(key, payload) {
  const sent = await store.getState('sent');
  if (sent[key.replace(/\./g, '_')]) return false;
  await store.setState('sent', { [key.replace(/\./g, '_')]: nowIso() });
  await notify.deliver({ ...payload, key });
  return true;
}

const tg = (icon, title, lines) => `${icon} <b>${esc(title)}</b>\n${lines.map(esc).join('\n')}`;

async function evalConnection(c, prev) {
  if (c.monitor === false) return;
  const label = c.label || (c.address || '').split(',').slice(0, 2).join(',');
  const cc = c.contacts || [];
  // 1. not active
  const down = c.status && !/^active$/i.test(c.status);
  if (down && !c.flags?.down) {
    await notify.deliver({ kind: 'down', key: 'down:' + c.id, cc, subject: `🔴 Airtel line ${short(c.id)} is ${c.status} – ${label}`, ...T.down(c), tg: tg('🔴', `Line ${short(c.id)} is ${c.status}`, [label, c.plan]) });
    await store.updateConnection(c.id, { 'flags.down': true });
  } else if (!down && c.flags?.down) await store.updateConnection(c.id, { 'flags.down': false });
  // 2. open service requests (once per SR)
  for (const r of c.openRequests || []) {
    if ((c.seenSR || []).includes(r.number)) continue;
    await notify.deliver({ kind: 'sr', key: 'sr:' + r.number, cc, subject: `ℹ️ Open Airtel service request ${r.number} – ${short(c.id)} ${label}`, ...T.sr(c, r), tg: tg('ℹ️', `Open request on ${short(c.id)}`, [label, `${r.caseType} – ${r.issue}`, `Status: ${r.status}`]) });
    await store.updateConnection(c.id, { seenSR: [...(c.seenSR || []), r.number] });
    c.seenSR = [...(c.seenSR || []), r.number];
  }
  // 3. plan / price / speed changed
  if (prev && prev.plan && (prev.plan !== c.plan || prev.price !== c.price || prev.speed !== c.speed)) {
    const was = `${prev.plan} · ${prev.price} · ${prev.speed}`;
    await notify.deliver({ kind: 'plan', key: 'plan:' + c.id, cc, subject: `ℹ️ Airtel plan changed – ${short(c.id)} ${label}`, ...T.plan(c, was), tg: tg('ℹ️', `Plan changed on ${short(c.id)}`, [`Before: ${was}`, `Now: ${c.plan} · ${c.price} · ${c.speed}`]) });
  }
}

async function evalBilling(b, conns) {
  const { remindDays } = cfg();
  const today = startOfDay(new Date());
  if (b.unpaid && b.unpaid.length) {
    for (const inv of b.unpaid) {
      const due = Date.parse(inv.due);
      const days = Number.isNaN(due) ? null : Math.round((startOfDay(new Date(due)) - today) / 864e5);
      let bucket;
      if (days === null) bucket = 'new';
      else if (days < 0) bucket = 'over:' + ymd(today);
      else { const r = [...remindDays].reverse().find(x => x >= days); bucket = r === undefined ? 'new' : 'd' + r; }
      const dd = days === null ? 99 : days;
      const when = dd < 0 ? `OVERDUE by ${-dd}d` : dd === 0 ? 'due TODAY' : `due in ${dd}d`;
      await once(`bill:${inv.id}:${bucket}`, { kind: 'bill', subject: `${dd <= 2 ? '🔴' : '🟠'} Airtel bill ${when} – ₹${inv.outstanding.toLocaleString('en-IN')} (disconnection risk)`, ...T.bill(inv, dd, conns),
        tg: tg(dd <= 2 ? '🔴' : '🟠', `Airtel bill ${when}`, [`Invoice ${inv.id}`, `Outstanding ₹${inv.outstanding.toLocaleString('en-IN')} · due ${inv.due}`, `${conns.length} lines at risk of disconnection`]) });
    }
  } else if (!b.upToDate) {
    await once('billunknown:' + ymd(today), { kind: 'bill', subject: '🟠 Airtel billing needs attention – “up to date” message is gone', ...T.billUnknown(b.summary), tg: tg('🟠', 'Airtel billing needs attention', [b.summary.slice(0, 200)]) });
  }
}

async function handleFailure(e) {
  const code = e.code || 'ERROR';
  const a = await store.getState('auth');
  const fails = (a.fails || 0) + 1;
  const hard = ['2FA', 'BAD_PASSWORD', 'CAPTCHA'].includes(code);
  let alerted = !!a.alerted;
  if ((hard || fails >= 2) && !alerted) {
    await notify.deliver({ kind: 'auth', key: 'auth:' + code, subject: '🔴 Airtel Monitor cannot read the portal – bills NOT being watched', ...T.auth(code, e.message), tg: tg('🔴', 'Airtel Monitor cannot log in', [e.message, 'Bills and disconnections are not being watched.']) });
    alerted = true;
  }
  await store.setState('auth', { fails, alerted, lastError: e.message.slice(0, 200), code });
  await store.setState('run', { at: nowIso(), ok: false, error: e.message.slice(0, 200), code });
}

async function runAll(manual = false) {
  if (running) return { skipped: true };
  running = true; phase = 'starting';
  const t0 = Date.now();
  try {
    const res = await scrapeAll({ email: process.env.AIRTEL_EMAIL, pass: process.env.AIRTEL_PASS, onProgress: p => { phase = p.replace(/\d{9,}\w*/, 'connection'); } });
    phase = 'saving';
    const now = nowIso();
    for (const sc of res.connections) {
      const prev = await store.getConnection(sc.id);
      const f = { address: sc.address, city: sc.city, account: sc.account, plan: sc.plan, lastChecked: now };
      if (sc.readOk) Object.assign(f, { status: sc.status, technology: sc.technology, price: sc.price, data: sc.data, speed: sc.speed, openRequests: sc.openRequests, lastRequest: sc.lastRequest, lastOk: now, error: '' });
      else f.error = sc.error || 'could not read';
      await store.upsertConnection(sc.id, f);
      const fresh = await store.getConnection(sc.id);
      if (sc.readOk) await evalConnection(fresh, prev && prev.lastOk ? prev : null);
    }
    await store.setState('billing', { ...res.billing, checkedAt: now });
    await evalBilling(res.billing, await store.connections());
    await store.setState('auth', { fails: 0, alerted: false, lastError: '', code: '' });
    await store.setState('run', { at: now, ok: true, error: '', took: Date.now() - t0, count: res.connections.length });
    return { ok: true };
  } catch (e) {
    console.error('Run failed:', e.code || '', e.message);
    await handleFailure(e);
    return { ok: false, error: e.message };
  } finally { running = false; phase = ''; if (!manual) schedule(); }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => runAll(false), cfg().intervalMin * 60000);
  timer.unref?.();
}
function start() { clearTimeout(timer); timer = setTimeout(() => runAll(false), 5000); }
const status = () => ({ running, phase });
module.exports = { runAll, start, schedule, status, cfg, evalBilling, evalConnection };
