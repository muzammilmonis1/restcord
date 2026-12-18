# RestCord interface

RestCord uses a single Discord-style workspace with a stacked conversation feed. Preserve chat IDs, accepted contacts, groups, voice sessions and file permissions. Contact nicknames belong to the viewer. Keep previous usernames reserved after an account rename.

At widths below 800px the menu opens the conversation list and rail together. Keep the Friends tabs reachable at 320px. The desktop voice stage stays in the matching conversation. Video, screen sharing and device controls need more room than a two-person voice call.

Use the same blue R mark and dark navy surfaces across sign-in, verification, account recovery and chat. Preserve alternate workspace themes and reduced motion. Keyboard users send with Enter and insert a line with Shift + Enter. Touch users can insert line breaks and tap Send. Keep unsent text and pending attachments scoped to the conversation.

Run npm test, npm run build and node --experimental-vm-modules --test scripts/test-*.mjs before release. Use two clients to verify media, notifications and reconnection against the configured backend.
