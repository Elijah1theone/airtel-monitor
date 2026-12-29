// Alert emails. Dark "techy" card; the severity bar pulses in clients that support CSS animation (Apple Mail, iOS Mail, Thunderbird).
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SEV = { critical: ['#ff4d5e', 'CRITICAL'], warning: ['#fbbf24', 'WARNING'], info: ['#22d3ee', 'NOTICE'], test: ['#a78bfa', 'TEST'] };

function render({ sev = 'info', title, lead, rows = [], note = '', cta = null, test = false }) {
  const [col, label] = SEV[test ? 'test' : sev] || SEV.info;
  const rowsHtml = rows.map(([k, v]) => `<tr><td style="padding:7px 0;color:#7b8db0;font:12px Consolas,monospace;letter-spacing:1px;text-transform:uppercase;width:42%">${esc(k)}</td><td style="padding:7px 0;color:#e6edf9;font:600 14px Consolas,monospace">${esc(v)}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}} @keyframes slide{from{background-position:0 0}to{background-position:200% 0}}
.bar{animation:slide 2.4s linear infinite} .dot{animation:pulse 1.2s infinite}
</style></head><body style="margin:0;background:#05070d;padding:24px 10px">
<table role="presentation" align="center" width="560" style="max-width:560px;width:100%;background:#0b1020;border:1px solid ${col}66;border-radius:14px;overflow:hidden;font-family:Segoe UI,Arial,sans-serif">
<tr><td class="bar" style="height:4px;background:linear-gradient(90deg,transparent,${col},transparent);background-size:200% 100%"></td></tr>
<tr><td style="padding:22px 24px 6px"><span class="dot" style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${col};box-shadow:0 0 10px ${col}"></span>
<span style="font:700 12px Consolas,monospace;letter-spacing:3px;color:${col};margin-left:8px">${label}</span>
<span style="font:11px Consolas,monospace;color:#4f6188;float:right">AIRTEL // MONITOR</span></td></tr>
<tr><td style="padding:6px 24px 0"><h1 style="margin:0;font:700 21px Segoe UI,Arial,sans-serif;color:#f3f8ff">${esc(title)}</h1>
<p style="margin:8px 0 0;font-size:14px;line-height:1.55;color:#aab8d4">${esc(lead)}</p></td></tr>
<tr><td style="padding:14px 24px"><table role="presentation" width="100%" style="border-top:1px solid #1d2a47;border-bottom:1px solid #1d2a47">${rowsHtml}</table></td></tr>
${note ? `<tr><td style="padding:0 24px 8px;font-size:13px;line-height:1.5;color:#aab8d4">${esc(note)}</td></tr>` : ''}
${cta ? `<tr><td style="padding:10px 24px 8px"><a href="${esc(cta.url)}" style="display:inline-block;background:${col};color:#05070d;text-decoration:none;font:700 13px Consolas,monospace;letter-spacing:1px;padding:11px 18px;border-radius:9px">${esc(cta.label)}</a></td></tr>` : ''}
<tr><td style="padding:14px 24px 20px;font:11px Consolas,monospace;color:#4f6188">${test ? 'This is a test message. No real problem was detected.' : 'Automated read-only check of the Airtel Business portal.'}</td></tr>
</table></body></html>`;
  const text = `[${label}] ${title}\n\n${lead}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n${note ? '\n' + note + '\n' : ''}${cta ? '\n' + cta.label + ': ' + cta.url + '\n' : ''}${test ? '\n(test message)\n' : ''}`;
  return { html, text };
}

const PORTAL = 'https://www.airtel.in/business/thanksforbusiness/selfcare/internet/billing/pay-and-download';
const short = id => String(id).replace(/_wifi$/, '');
const connRows = c => [['Connection', short(c.id)], ['Site', c.label || (c.address || '').split(',').slice(0, 2).join(',')], ['Plan', c.plan], ['Price', c.price]];

const T = {
  test: () => render({ test: true, sev: 'info', title: 'Test alert from Airtel Monitor', lead: 'If you can read this, email delivery from the monitor works.', rows: [['Sent at', new Date().toLocaleString('en-IN')]] }),
  bill: (inv, days, conns) => render({
    sev: days <= 2 ? 'critical' : 'warning',
    title: days < 0 ? `Airtel bill OVERDUE by ${-days} day${days === -1 ? '' : 's'} – disconnection risk` : days === 0 ? 'Airtel bill is due TODAY – pay to avoid disconnection' : `Airtel bill due in ${days} day${days === 1 ? '' : 's'}`,
    lead: `Invoice ${inv.id} for the Airtel Business account has an outstanding amount. Unpaid bills can lead to suspension of the internet lines below.`,
    rows: [['Invoice', inv.id], ['Status', inv.status], ['Due date', inv.due], ['Amount', '₹' + inv.amount.toLocaleString('en-IN')], ['Outstanding', '₹' + inv.outstanding.toLocaleString('en-IN')], ['Lines at risk', conns.length + ' connections']],
    note: conns.map(c => `${short(c.id)} – ${c.label || (c.address || '').split(',').slice(0, 2).join(',')} (${c.price})`).join('\n'),
    cta: { label: 'OPEN BILLING PAGE', url: PORTAL } }),
  billUnknown: (summary) => render({ sev: 'warning', title: 'Airtel no longer shows “payment is up to date”', lead: 'The dashboard billing message changed, which usually means a bill is pending. The invoice table did not show an unpaid row, so please check the portal.', rows: [['Portal says', summary || '(empty)']], cta: { label: 'OPEN BILLING PAGE', url: PORTAL } }),
  down: c => render({ sev: 'critical', title: `Connection ${short(c.id)} is not Active`, lead: `Airtel reports this line as “${c.status}”. It may be suspended or disconnected.`, rows: [...connRows(c), ['Status', c.status]], cta: { label: 'OPEN PORTAL', url: PORTAL } }),
  sr: (c, r) => render({ sev: 'info', title: `Open service request on ${short(c.id)}`, lead: 'A service request for this connection is not closed yet.', rows: [...connRows(c), ['SR number', r.number], ['Status', r.status], ['Type', r.caseType + (r.issue ? ' – ' + r.issue : '')], ['Raised', r.raised]] }),
  plan: (c, was) => render({ sev: 'info', title: `Plan changed on ${short(c.id)}`, lead: 'The plan, price or speed of this connection is different from the last check.', rows: [...connRows(c), ['Before', was], ['Speed', c.speed]] }),
  auth: (code, msg) => render({ sev: 'critical', title: 'Airtel Monitor cannot log in', lead: msg + '. Until this is fixed, bills and disconnections are NOT being watched.', rows: [['Reason code', code], ['What to do', code === '2FA' ? 'Airtel added OTP/2FA. Automatic login cannot continue.' : code === 'BAD_PASSWORD' ? 'Update AIRTEL_PASS in .env and restart.' : 'Open the portal in a browser and check it still works.']], cta: { label: 'OPEN PORTAL', url: 'https://www.airtel.in/business/thanksforbusiness/' } }),
};
module.exports = { T, short };
