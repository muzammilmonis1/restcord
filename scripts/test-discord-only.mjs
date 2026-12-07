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
assert.match(worker, /restcord-shell-v31/, 'Service worker cache must be versioned');
assert.doesNotMatch(worker, /whatsapp\.css|doodles\.svg/i, 'Legacy chat assets must not be cached');
assert.doesNotMatch(build, /whatsapp\.css|doodles\.svg/i, 'Legacy chat assets must not be copied into the build');

console.log('RestCord Discord-only UI checks passed.');
