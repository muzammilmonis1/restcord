# RestCord

Discord-inspired messaging application with real accounts, six-digit email verification, friend requests, DMs, servers, invites and text channels. MySQL 8 or MariaDB with InnoDB and utf8mb4_unicode_ci is required. Messages refresh via polling; voice/video, uploads, presence, roles and moderation are not implemented yet.

## Setup
1. Create a dedicated MySQL database and a restricted user with permission to create tables and read/write only that database. Configure remote access on port 3306 and TLS with a trusted certificate (optionally provide `DB_SSL_CA`). TLS is required by default; do not disable encryption over public networks.
2. Add `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `AUTH_SECRET` (unique random 32+ characters) in Vercel environment variables. Keep credentials server-side.
3. For Google SMTP set only `SMTP_USER` (Gmail address) and `SMTP_PASS` (Google App Password, not your normal account password). Enable two-step verification in the Google account first. `SMTP_HOST` defaults to smtp.gmail.com, port 465, sender RestCord <SMTP_USER>. Redeploy after updating variables.
4. Run `npm install` and `node scripts/build.mjs` for syntax checks. Vercel uses this build automatically. Cookies require HTTPS.
5. POST `{ "action": "health" }` to `/api/rest` to check database connectivity and whether SMTP credentials are present. This does not verify actual email delivery.
6. Test two accounts with real email delivery, accepted friend requests, DMs, server invites, channel messaging and unauthorized access before launch.

Tables are created on the first configured API request. Missing configuration returns HTTP 503. No fake users or messages are created.
