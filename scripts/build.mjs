import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { execFileSync } from 'node:child_process';
const html=readFileSync('index.html','utf8');
for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new Script(match[1],{filename:'client.js'});
execFileSync(process.execPath,['--check','api/rest.js'],{stdio:'inherit'});
mkdirSync('public',{recursive:true});copyFileSync('index.html','public/index.html');console.log('RestCord client and API syntax checks passed.');
