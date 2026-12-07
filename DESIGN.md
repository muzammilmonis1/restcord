# RestCord interface

WhatsApp-inspired chat is the default on desktop and mobile. Discord-inspired layouts remain an optional workspace mode in Settings → Appearance; they are not the baseline for new features.

Both modes share chat IDs, accepted contacts, groups, voice sessions, and file permissions. Do not introduce ads, catalogs, communities, or paid tiers into the interface. Use viewer-only saved contact names over usernames only for that viewer. Preserve old username reservations on account rename.

## RestCord visual refresh

The default chat uses forest-green surfaces, warm off-white text, and a pale-lime action color. Sign-in pairs a lightweight, explicitly illustrative conversation with a focused form; tablet/mobile prioritize the form. The signed-in home offers real actions and accepted-friend shortcuts, never invented activity or presence.

`restcord.css` is the final presentation layer after the existing inline styles and `whatsapp.css`. App and settings rules are scoped to `data-interface="whatsapp"`; Discord workspace layout remains separate. The stylesheet is copied by the Vercel build and included in service-worker shell v31. No external fonts, images, services, new runtime packages, database changes, or deployment credentials are required.

### Checks

- `npm test` runs all Node regression tests; `npm run test:ui` covers auth rendering, password visibility, submit/error states, account-data escaping, home actions, dialog focus boundaries, and offline asset wiring using DOM test doubles.
- `node scripts/build.mjs` checks client/API/worker syntax and publishes static assets to `public`, as configured in `vercel.json`.
- Before production, visually inspect 320, 390, 768, 1024, and 1440 px widths in real browsers. These Node tests do not validate layout or browser accessibility.
- Check login, signup, verification, and reset; use Tab/Shift+Tab and password visibility controls. Confirm errors allow another submission.
- Check empty/populated chat lists, search and filters, long usernames/messages, both message alignments, all three chat themes, density preferences, attachments, and the composer with the mobile keyboard open.
- Open all settings sections; save/cancel/close; check mobile navigation, reduced motion, visible focus, contrast, and the optional Discord workspace. Test calls on two real devices.
- After deployment, reload an installed app and confirm `/restcord.css` loads; verify its offline fallback after the new service worker activates.

Browser validation was not run in the sandbox: no browser was installed, and registry DNS resolution prevented installing browser tooling. The connected Vercel production deployment was not modified.
