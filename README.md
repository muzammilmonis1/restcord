# RestCord

Discord-inspired messaging application. Real accounts, six-digit email verification, friend requests, DMs, server creation, invitation codes, text channels and member lists. PostgreSQL is required. Messages refresh via polling; voice/video, uploads, presence, roles and moderation are not implemented in this version.

## Setup
1. Connect a dedicated PostgreSQL database using a pooled TLS connection URL. The database role must have permission to create the `restcord` schema and tables. No other schemas are modified.
2. In Vercel → Project → Settings → Environment Variables configure `DATABASE_URL`, `AUTH_SECRET` (a unique random 32+ character secret), `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` (verified sender). Keep secrets server-side; never add actual values to GitHub. Redeploy after saving.
3. Run `npm install` and `node scripts/build.mjs` for syntax checks. Vercel uses this build automatically. Cookies require HTTPS for normal authentication.
4. Verify two distinct accounts with real email delivery; send/accept a friend request, exchange DMs, create a server, share an invite, join from the second account and send a channel message. Also test unauthorized conversation access.

The database schema is initialized on first configured API request. No demo users or fake messages are created. A missing configuration returns HTTP 503. Before a public production launch, complete integration tests, abuse review and monitoring.
