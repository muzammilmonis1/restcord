# RestCord

RestCord is a private, Discord-style messaging app. Desktop and mobile use the same workspace model: a server/group rail, a conversation sidebar, a compact avatar-and-timestamp message feed, and a persistent composer. There is one interface; no alternate chat-bubble layout.

## Current application

- Email/password accounts with email verification, unique usernames, sessions, and password reset.
- Accepted-friend DMs and private groups, with group membership and channel access checks.
- Compact message feed, grouped consecutive messages, optimistic sending, send/retry states, and drafts.
- First history request loads the latest 25 messages. Older history is paginated; new messages and call signals are fetched incrementally.
- JPG, PNG, WebP, PDF, and recorded voice-note attachments. Files are protected by conversation membership checks and are not end-to-end encrypted.
- Direct voice and 1:1 camera video calls, plus group voice calls (up to six participants). Group calls remain audio-only. Camera permission is optional, so a user can still join a video call in listen-only mode if their camera is unavailable.
- Browser push notifications, notification click-through, and installable PWA support. Push requires HTTPS, browser permission, and a supported service worker / device.
- Profile photos, banners, display names, About me, presence, contact nicknames, and per-device appearance settings.
- Discord-style responsive mobile navigation: the server/group rail stays available and the conversation list opens as a drawer.

## Production configuration

Set these in Vercel. Never commit credentials or paste secrets into source files.

### MySQL

Required: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and a random `AUTH_SECRET` of at least 32 characters.

Use a dedicated MySQL 8 / compatible MariaDB database, UTF-8 (`utf8mb4`) and TLS. The current production configuration reports an encrypted connection, but does not have `DB_SSL_CA`; with `DB_SSL_MODE=required`, certificate verification is relaxed for compatibility. For full server-certificate verification, configure a trusted CA (if the provider uses a private CA) in `DB_SSL_CA` and set `DB_SSL_MODE=verify-full`. Test the change against a preview database before changing production. The public health response at `/api/rest?health=1` reports `encrypted` and `certificateVerified` separately; encrypted transport alone does not mean the server certificate was verified.

The application uses schema version 10 and creates missing tables on startup. Back up production before any schema migration. Existing account and message data should be preserved.

### Email

Set `SMTP_USER` and `SMTP_PASS` (Google App Password). Optional: `SMTP_HOST`, `SMTP_PORT`, and an authorized `SMTP_FROM`. The health endpoint confirms that SMTP credentials are configured; it does not prove delivery to every recipient. Test verification and password-reset emails using real inboxes.

### WebRTC / TURN

Production currently has no TURN credentials, so calls use the configured STUN servers only. This can fail on restrictive NATs, mobile networks, and corporate firewalls.

Choose one supported TURN configuration:

- Self-hosted coturn: `RESTCORD_TURN_URLS` (comma-separated `turn:` / `turns:` URLs) and `RESTCORD_TURN_SECRET` (32+ character shared secret). The backend generates time-limited per-user credentials.
- Cloudflare Realtime TURN: `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_KEY_TOKEN`.

Do not expose the TURN shared secret or Cloudflare token to the browser. The backend returns short-lived ICE credentials. Test direct and group calls across different networks and devices after configuring TURN.

## Build and tests

Use Node 22.

```bash
npm install
npm run check
npm run test:ui
npm run test:storage
npm run build
```

The build script checks the inline client JavaScript, API JavaScript, service worker, Discord-only UI invariants, and copies the static app shell into `public/`.

## Release smoke tests

Before production rollout, verify:

1. Register two test accounts, receive the verification email, sign in, sign out, and complete a password reset.
2. Send DMs and group messages, attach images/PDFs/voice notes, retry a failed send, and page backwards through message history.
3. Confirm a third account cannot read private DMs, group messages, or attachments.
4. Test incoming push notifications with the browser open, in the background, and with the installed PWA where supported.
5. Test direct voice, direct video, and group voice calls on separate Wi-Fi/mobile networks, including camera/mic toggles, mute, leave/rejoin, end, and page reload.
6. Test narrow mobile, tablet, and desktop widths. Confirm the Discord rail, channel/group drawer, member details, and composer remain usable.
7. Check the production health endpoint and Vercel runtime logs after release.

## Known limitations

- Group voice channels are audio-only; camera video is supported for direct 1:1 calls.
- Without TURN, calls may fail across restrictive networks.
- Reloading a live call is not guaranteed to restore the peer connection.
- TLS is encrypted in current production, but database server-certificate verification still needs a trusted CA configuration.
- Attachments are access-controlled but are not end-to-end encrypted.
