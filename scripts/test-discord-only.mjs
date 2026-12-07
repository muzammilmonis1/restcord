import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const html = readFileSync('index.html', 'utf8');
const worker = readFileSync('sw.js', 'utf8');
const build = readFileSync('scripts/build.mjs', 'utf8');

assert.match(html, /const interfaceMode=\(\)=>'discord';/, 'Discord must be the only interface');
assert.match(html, /const messageLayout=\(\)=>'stacked';/, 'Messages must use the compact feed');
assert.match(html, /const safeStyle=\(\)=>'compact';/, 'Bubble mode must not be selectable');
assert.match(html, /@media\(max-width:799px\)[\s\S]*?\.orbit-app\[data-interface=discord\]/, 'Mobile Discord layout must exist');
assert.match(html, /discord-call-restore/, 'Minimized mobile calls must remain reachable');
assert.match(html, /data-act="videoCall"/, 'Direct video calls must be reachable from a DM');
assert.match(html, /function enableCallCamera\(c\)/, 'Direct video calls must have camera controls');
assert.match(html, /id="remote-video"/, 'Direct video calls must render a remote video surface');
assert.doesNotMatch(html, /whatsapp|interfaceOptions|maybeInterfaceHint|data-style=[\"']bubbles|doodles\\.svg/i, 'No alternate chat interface or bubble theme may remain in the client');
assert.match(worker, /restcord-shell-v34/, 'Service worker cache must be versioned');
assert.match(html, /function patchRoot\(markup\)/, 'Navigation must patch the mounted workspace instead of replacing the app');
assert.match(html, /async function loadInbox\(initial=false\)/, 'Inbox updates must be polled incrementally');
assert.match(html, /function updateInboxRow\(m,initial=false\)/, 'Incoming messages must update conversation previews');
assert.match(html, /api\('heartbeat'\)/, 'Presence must refresh while a user is active');
assert.match(html, /response\.message/, 'Optimistic sends must reconcile with the saved message');
assert.match(html, /discord-active-panel/, 'Friends view must include an Active Now panel');
assert.match(html, /const pendingTab=tab==='pending',adding=tab==='add',onlineTab=tab==='online'/, 'Friends view must include an Online filter');
assert.doesNotMatch(worker, /whatsapp\.css|doodles\.svg/i, 'Legacy chat assets must not be cached');
assert.doesNotMatch(build, /whatsapp\.css|doodles\.svg/i, 'Legacy chat assets must not be copied into the build');

assert.match(html, /Discord-native voice stage/, 'Discord calls must use the dedicated compact voice stage');
assert.match(html, /#voice-stage \.call-panel[\s\S]*?max-height:260px/, 'Voice calls must not consume most of the chat viewport');
assert.match(html, /function maybeApplyAppUpdate\(\)/, 'A new deployment must apply without a manual refresh');
assert.match(html, /reg\.update\(\)/, 'Open clients must periodically check for a new deployment');
assert.match(worker, /visibilityState==='visible'&&client\.focused/, 'Foreground app sessions must not show WhatsApp-style message popups');



assert.ok(html.includes("String(call.peer)===String(view.id)"), 'A direct call must dock in the matching DM even if API ID types differ');
assert.doesNotMatch(html, /view\.kind==='dm'&&call\?\.peer===view\.id&&!call\?\.incoming/, 'Incoming calls in the active DM must not be forced into a floating overlay');
assert.doesNotMatch(html, /\.chat:has\(#voice-stage \.call-panel\)|\.orbit-app:has\(#voice-stage \.call-panel\)/, 'A call must not resize the app, message feed, or composer');
assert.match(html, /#voice-stage \.call-panel\{[\s\S]*?min-height:0!important;max-height:144px!important/, 'Voice stage must stay compact on desktop');
assert.match(html, /body\[data-interface=discord\]>.call-panel\{[\s\S]*?bottom:82px!important/, 'Calls outside the active DM must use a compact dock instead of a centered modal');

assert.match(html, /discord-app-titlebar/, 'Discord desktop app must have a compact title strip');
assert.match(html, /grid-template-columns:72px 304px minmax\(0,1fr\)/, 'Desktop column geometry must match reference');
assert.match(html, /discord-dm-presence/, 'Direct messages must include live presence dots');
assert.match(html, /discord-settings-modal \.settings-dialog/, 'Settings modal must use the reference dark geometry');
assert.match(html, /@media\(max-width:799px\)/, 'Mobile UI must remain responsive');
console.log('RestCord Discord-only UI checks passed.');
