import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { execFileSync } from 'node:child_process';
const html=readFileSync('index.html','utf8');
for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new Script(match[1],{filename:'client.js'});
execFileSync(process.execPath,['--check','api/rest.js'],{stdio:'inherit'});execFileSync(process.execPath,['scripts/test-discord-only.mjs'],{stdio:'inherit'});execFileSync(process.execPath,['--experimental-vm-modules','--test','scripts/test-attachment-storage.mjs'],{stdio:'inherit'});
mkdirSync('public',{recursive:true});copyFileSync('index.html','public/index.html');for(const f of ['manifest.webmanifest','icon.svg','install-192.png','install-512.png','sw.js'])copyFileSync(f,'public/'+f);new Script(readFileSync('sw.js','utf8'),{filename:'sw.js'});console.log('RestCord client, worker and API syntax checks passed.');
