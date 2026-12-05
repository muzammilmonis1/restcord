# RestCord

Browser messaging with email verification, unique usernames, accepted friend requests, DMs, servers, text channels, and audio-only calls. Users can choose a compact feed or chat bubbles with a doodle background. Appearance and noise-reduction preferences are stored per browser; the profile picture is account-wide.

- Messages can include JPG, PNG, WebP, PDF, or a recorded voice note, up to 2 MiB each. Avatar uploads are limited to 384 KiB. Audio codec support depends on the browser. Files are stored in MySQL, not a public bucket, and are available only alongside the corresponding authorized conversation. They are not end-to-end encrypted.
- The caller can pause/resume or end the call. A joined guest can leave and rejoin on the same open page as long as the live peer connection remains available. Leaving or pausing releases the microphone. Reloading is not guaranteed to reconnect. WebRTC currently uses STUN; restrictive networks may require TURN.
- Schema v4 adds tables for attachments, avatars, and call ownership. There are no destructive migrations. Use a separate preview database, and back up production before enabling the upgrade.

## Setup and smoke tests

1. Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and a random 32+ character `AUTH_SECRET` in Vercel. Use a dedicated MySQL 8/MariaDB database with TLS and a trusted certificate (optionally `DB_SSL_CA`). The DB user needs permission to create tables and read/write this database only.
2. Set `SMTP_USER` and `SMTP_PASS` (Google App Password) for verification and reset mail. Enable Google 2-Step Verification first. Never check in credentials.
3. Run `npm install` and `node scripts/build.mjs`. The Vercel production build publishes the resulting static client and `/api/rest`. Use HTTPS for media devices and session cookies.
4. Verify two signed-in test accounts: friend requests, text, image, PDF, recorded voice, avatar, layout selection, and caller/guest pause/rejoin/end. Use a third account to confirm it cannot read either DM attachments or member-only channel files. Test a supported iOS Safari and Android Chromium device before calling cross-device playback verified.

## Groups draft

The app lists private group chats instead of servers or channels. Each group has one conversation. The creator can add accepted friends, up to 25 members total. Legacy servers, channels and their history are not deleted or automatically migrated. The first history request loads the latest 25 messages; older pages load on scroll or using the history button.

Group calls support up to six participants, with explicit Join and Leave and a separate host-only End action. The live call is announced inside the open group. Signaling uses polling and audio uses peer-to-peer WebRTC; TURN is not included. Validate with multiple real devices and an isolated MySQL database before release. Files still use the existing storage; this branch does not implement storage migration or viewport virtualization.

## Desktop and settings

By default the desktop uses an avatar-and-timestamp feed with a right-side profile card on wide screens, while mobile uses chat bubbles. The layout and theme can be overridden in Settings. Display name, About me, profile color, profile photo, and manually chosen status are account-wide. The username remains unique and unchanged. Peer profiles are limited to accepted friends or members of a shared group; email is shown only in the user's own account settings. In-chat search applies to messages loaded in the current conversation.
