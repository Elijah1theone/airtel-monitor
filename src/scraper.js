// Read-only scraper for Airtel Business "Thanks for Business". Logs in with email+password, reads pages, never clicks Pay/Raise/anything that changes data.
const { chromium } = require('playwright');

const BASE = 'https://www.airtel.in/business/thanksforbusiness/';
const SC = BASE + 'selfcare/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

class AirtelError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const lines = t => t.replace(/\t/g, '\n').split(/\n+/).map(s => s.trim()).filter(Boolean);

async function login(page, email, pass) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('#username', { timeout: 25000 });
  await page.fill('#username', email);
  await page.click('#kc-login');
  try { await page.waitForSelector('#password', { timeout: 20000 }); }
  catch { throw new AirtelError('LOGIN_FLOW', 'Password step did not appear (Airtel may have changed the login or asks for an OTP)'); }
  await page.fill('#password', pass);
  await page.click('#kc-login');
  try { await page.waitForURL(/selfcare/, { timeout: 60000 }); }
  catch {
    const url = page.url();
    const t = (await page.innerText('body').catch(() => '')).toLowerCase();
    const onLoginPage = /login-actions|openid-connect|\/login/.test(url);
    if (/captcha/.test(t)) throw new AirtelError('CAPTCHA', 'Airtel is asking for a captcha');
    if (onLoginPage && /(invalid|incorrect|wrong)\s+(username|email|password|credentials)|invalid user/.test(t)) throw new AirtelError('BAD_PASSWORD', 'Airtel rejected the email or password');
    if (onLoginPage && /\botp\b|verification code|one.time password/.test(t)) throw new AirtelError('2FA', 'Airtel now asks for an OTP / 2FA after the password');
    throw new AirtelError('LOGIN_SLOW', 'Login did not finish in time (portal slow or changed); will retry');
  }
  await sleep(3000);
}

async function readConnections(page) {
  await page.goto(SC + 'internet/Internet/connections/dashboard', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /_wifi|Connection Number/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
  await sleep(2500);
  const L = lines(await page.innerText('body'));
  const out = [];
  const idRe = /^\d{6,}_\w+$/;
  const stop = i => /^(Feedback|©)/.test(L[i]);
  for (let i = 0; i < L.length; i++) {
    if (!idRe.test(L[i])) continue;
    let j = i + 1; const chunk = [];
    while (j < L.length && !idRe.test(L[j]) && !stop(j)) chunk.push(L[j++]);
    // chunk: billable account, city, address..., plan
    out.push({ id: L[i], account: chunk[0] || '', city: chunk[1] || '', address: chunk.slice(2, -1).join(', '), plan: chunk[chunk.length - 1] || '' });
  }
  return out;
}

async function readDetail(page, id) {
  await page.goto(SC + 'internet/Internet/connections/detail/' + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /CONNECTION SUMMARY/i.test(document.body.innerText), null, { timeout: 30000 });
  await sleep(2000);
  const L = lines(await page.innerText('body'));
  const after = k => { const i = L.indexOf(k); return i >= 0 ? L[i + 1] || '' : ''; };
  const d = { status: after('Status'), technology: after('Technology'), price: after('Plan Price'), data: after('Data'), speed: after('Speed Offered'), openRequests: [], lastRequest: null };
  const sr = L.findIndex(x => /^Latest Service Requests/i.test(x));
  if (sr >= 0) {
    const issueHdr = L.indexOf('Issue Type', sr);
    for (let i = issueHdr + 1; i < L.length && !/^(Feedback|©)/.test(L[i]); i++) {
      if (/^\d{9,13}$/.test(L[i])) {
        const status = L[i + 1] || '';
        const rec = { number: L[i], status, raised: [L[i + 2], L[i + 3]].filter(Boolean).join(' '), caseType: '', issue: '' };
        const tail = L.slice(i + 2, i + 10); // raised date/time, resolved date/time (if closed), case type, issue
        const ci = tail.findIndex(x => /^(Complaint|Request|Query|Service|Fault)/i.test(x));
        if (ci >= 0) { rec.caseType = tail[ci]; rec.issue = tail[ci + 1] || ''; }
        if (!d.lastRequest) d.lastRequest = rec;
        if (!/closed|resolved|cancel/i.test(status)) d.openRequests.push(rec);
      }
    }
  }
  return d;
}

async function readBilling(page) {
  await page.goto(SC + 'internet/dashboard/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /Billing and Payments/i.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
  await sleep(2500);
  const L = lines(await page.innerText('body'));
  const bi = L.findIndex(x => /^Billing and Payments/i.test(x));
  const block = bi >= 0 ? L.slice(bi + 1, bi + 14).filter(x => !/^Related actions|^Download Bill|^View |^Learn How|^Payment History|^Service Requests/i.test(x)) : [];
  const text = block.join(' | ');
  const upToDate = /up\s?-?to\s?-?date/i.test(text);
  const lastPaid = block.find(x => /paid on/i.test(x)) || '';
  // invoices table (read only)
  let invoiceTotal = null; const invoices = [];
  try {
    await page.goto(SC + 'internet/billing/pay-and-download', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /Total Invoices/i.test(document.body.innerText) && /Download|No Result/i.test(document.body.innerText), null, { timeout: 30000 });
    await sleep(2000);
    const M = lines(await page.innerText('body'));
    const ti = M.findIndex(x => /Total Invoices/i.test(x));
    const m = ti >= 0 && M[ti].match(/(\d+)\s*Total Invoices/i);
    invoiceTotal = m ? Number(m[1]) : null;
    const money = x => Number(String(x || '').replace(/[^\d.]/g, '')) || 0;
    for (let i = ti; i >= 0 && i < M.length - 6; i++) {
      if (/^[A-Z]{1,4}\d+[A-Z]\d+$/.test(M[i]) && /^\d{8,}$/.test(M[i + 1])) {
        invoices.push({ id: M[i], status: M[i + 2], due: M[i + 3], delay: M[i + 4], amount: money(M[i + 5]), outstanding: money(M[i + 6]) });
        i += 6;
      }
    }
  } catch { /* optional */ }
  const unpaid = invoices.filter(v => !/^paid$/i.test(v.status) || v.outstanding > 0);
  const pending = unpaid.length > 0 || !upToDate;
  return { upToDate, pending, summary: text.slice(0, 300), lastPaid, invoiceTotal, invoices: invoices.slice(0, 12), unpaid };
}

async function scrapeAll({ email, pass, onProgress = () => {} }) {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-IN' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);
    onProgress('logging in');
    try { await login(page, email, pass); }
    catch (e) { if (['BAD_PASSWORD', '2FA', 'CAPTCHA'].includes(e.code)) throw e; onProgress('retrying login'); await sleep(5000); await login(page, email, pass); }
    onProgress('reading connections');
    const conns = await readConnections(page);
    if (!conns.length) throw new AirtelError('NO_CONNECTIONS', 'Logged in but found no internet connections (page layout may have changed)');
    for (const c of conns) {
      onProgress('reading ' + c.id);
      try { Object.assign(c, await readDetail(page, c.id), { readOk: true }); }
      catch (e) { c.readOk = false; c.error = e.message.slice(0, 160); }
    }
    onProgress('reading billing');
    const billing = await readBilling(page);
    return { connections: conns, billing };
  } finally { await browser.close().catch(() => {}); }
}

module.exports = { scrapeAll, AirtelError };
