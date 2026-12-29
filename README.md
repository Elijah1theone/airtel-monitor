# Airtel Monitor

Watches an **Airtel Business ("Thanks for Business")** account and warns you **before** an internet line is disconnected for non-payment.

It logs in read-only with email + password, reads every internet connection and the invoice table, shows them on a live dashboard, and alerts by **email** and **Telegram**.

## What it alerts on
- An invoice becomes unpaid, then reminders at 5, 2 and 0 days before the due date, and daily once overdue.
- A line is no longer `Active`.
- A new open service request on a line, or a plan / price / speed change.
- The monitor itself cannot log in (for example Airtel adds an OTP), so you are never silently unprotected.

Each alert is sent once per event. It never clicks Pay, Recharge or Raise Request.

## Quick start (Docker)
```bash
cp .env.example .env      # fill in AIRTEL_EMAIL, AIRTEL_PASS, SMTP_*, MONGO_PASSWORD
docker compose up -d --build
```
Open http://localhost:3001. The first check runs a few seconds after start and takes about two minutes.

## Telegram
1. Message **@BotFather**, send `/newbot`, copy the token into `TELEGRAM_BOT_TOKEN` in `.env`, and restart.
2. Open your bot in Telegram and send it any message.
3. On the dashboard press **Link chat**, then **Test**.

## Security notes
- Credentials live only in `.env` (git-ignored). Use a dedicated Airtel user with view-only access if your plan allows it.
- Without `ADMIN_PASS` the dashboard listens on localhost only. Set `ADMIN_PASS` before exposing it on a network.
- This reads a third-party website. If Airtel adds OTP/2FA or a captcha, automatic login stops; the app emails you and does not try to bypass it.
- Use only with an account you are authorised to access.

## Layout
`src/scraper.js` Playwright reader · `src/monitor.js` checks and alert rules · `src/notify.js` email + Telegram · `src/store.js` MongoDB · `public/index.html` dashboard.

## License
MIT
