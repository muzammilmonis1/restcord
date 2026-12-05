// Run: node --experimental-vm-modules --test scripts/test-profile-backend.mjs
import { readFileSync } from 'node:fs';
import { createHash, createHmac, webcrypto } from 'node:crypto';
import { Writable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source=readFileSync(new URL('../api/rest.js',import.meta.url),'utf8');
const alice='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',bob='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',stranger='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const users=new Map([[alice,'alice'],[bob,'bob'],[stranger,'other']]);
const sessions=new Map([...users].map(([id],i)=>[createHash('sha256').update(String(i+1).repeat(64)).digest('hex'),id]));
const media=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2fcAAAAASUVORK5CYII=','base64');
const attachment={mime:'image/png',name:'test.png',data:media.toString('base64')};
const cookies=new Map([...users].map(([id],i)=>[id,'rc_session='+String(i+1).repeat(64)]));
const env={DB_HOST:'fixture.local',DB_NAME:'restcord',DB_USER:'test',DB_PASSWORD:'test',AUTH_SECRET:'r'.repeat(32),BLOB_READ_WRITE_TOKEN:'fixture-token'};
const pair=(a,b)=>[a,b].sort().join('/');
const conflict=()=>Object.assign(Error('duplicate'),{code:'ER_DUP_ENTRY'});

class Response extends Writable {
 constructor(){super();this.headers={};this.statusCode=200;this.chunks=[]}
 _write(chunk,_encoding,cb){this.chunks.push(Buffer.from(chunk));cb()}
 setHeader(key,val){this.headers[key.toLowerCase()]=val}
 status(code){this.statusCode=code;return this}
 send(value){this.end(value);return this}
 json(value){return this.send(JSON.stringify(value))}
 get bytes(){return Buffer.concat(this.chunks)}
 get body(){return JSON.parse(this.bytes)}
}

async function harness(settings={},fakeFetch=globalThis.fetch){
 let accountNames=new Map(users),handles=new Map(),links=new Map(),legacy=new Map([[alice,media]]),nicknames=new Map(),friends=new Set([pair(alice,bob)]);
 const objects=new Map(),reads=[],deferred=[],lookups=[];
 const profile=(id)=>({id,username:accountNames.get(id),has_avatar:links.has(id+'/avatar')||legacy.has(id),has_banner:links.has(id+'/banner'),presence:'online'});
 const allowed=(actor,target)=>actor===target||friends.has(pair(actor,target));
 let queue=Promise.resolve();
 const raw={
  on(){},
  async getConnection(){
   let release,restore;
   return {query:async (stmt,args)=>{
    if(stmt==='begin'){
     const prior=queue;queue=new Promise(r=>{release=r});await prior;
     restore={accountNames:new Map(accountNames),handles:new Map(handles),links:new Map(links),legacy:new Map(legacy),nicknames:new Map(nicknames)};
     return [[]];
    }
    if(stmt==='commit'||stmt==='rollback'){
     if(stmt==='rollback')({accountNames,handles,links,legacy,nicknames}=restore);
     release();release=null;return [[]];
    }
    return raw.query(stmt,args);
   },release(){release?.()}};
  },
  async query(stmt,args=[]){
   if(/^(SET |SELECT version |CREATE |INSERT IGNORE INTO rc_schema_version)/i.test(stmt))return [[]];
   if(stmt.startsWith('INSERT IGNORE INTO rc_usernames')){for(const [id,name] of accountNames)if(!handles.has(name))handles.set(name,id);return [[]]}
   if(stmt.includes('from sessions s join users u')){
    const id=sessions.get(args.at(-1));return [id?[profile(id)]:[]];
   }
   if(stmt.startsWith('INSERT INTO limits'))return [{affectedRows:1}];
   if(stmt.startsWith('SELECT count FROM limits'))return [[{count:1}]];
   if(stmt.startsWith('insert into rc_usernames')){assert.match(stmt,/on duplicate key update uid=rc_usernames.uid/);if(!handles.has(args[0]))handles.set(...args);return [{affectedRows:1}]}
   if(stmt.startsWith('select uid from rc_usernames')){assert.match(stmt,/for update/);const uid=handles.get(args[0]);return [uid?[{uid}]:[]]}
   if(stmt.startsWith('select username from users')){assert.match(stmt,/verified for update/);return [[{username:accountNames.get(args[0])}]]}
   if(stmt.startsWith('update users set username=')){const [name,id]=args;if([...accountNames].some(([k,v])=>k!==id&&v===name))throw conflict();accountNames.set(id,name);return [{affectedRows:1}]}
   if(stmt.startsWith('insert into users')){const [id,name]=args;if([...accountNames.values()].includes(name))throw conflict();accountNames.set(id,name);return [{affectedRows:1}]}
   if(stmt.startsWith('update users set code='))return [{affectedRows:1}];
   if(stmt.includes('from rc_usernames n join users u')){const id=handles.get(args[0]);lookups.push(args[0]);return [id&&accountNames.has(id)?[{id}]:[]]}
   if(stmt.includes('where u.username=')&&stmt.includes('not exists(select 1 from rc_usernames')){const id=[...accountNames].find(([,name])=>name===args[0])?.[0];return [id&&!handles.has(args[0])?[{id}]:[]]}
   if(stmt.startsWith('insert into friends'))return [{affectedRows:1}];
   if(stmt.startsWith('select accepted from friends')){assert.match(stmt,/for update/);return [[{accepted:friends.has(pair(...args.slice(0,2)))}]]}
   if(stmt.startsWith('insert into rc_contact_nicknames')){nicknames.set(args.slice(0,2).join('/'),args[2]);return [{affectedRows:1}]}
   if(stmt.startsWith('delete from rc_contact_nicknames')){nicknames.delete(args.join('/'));return [{affectedRows:1}]}
   if(stmt.includes('from friends f join users u')){
    assert.match(stmt,/on f.accepted and n.owner_uid=\? and n.peer_uid=u.id/);
    const reader=args[0],other=reader===alice?bob:alice;
    return [[{...profile(other),accepted:friends.has(pair(reader,other)),nickname:friends.has(pair(reader,other))?nicknames.get(reader+'/'+other):null}]];
   }
   if(stmt.startsWith('select s.id,s.name,s.owner,')&&stmt.includes('from rc_groups'))return [[]];
   if(stmt.startsWith('select id from users where id=')){assert.match(stmt,/for update/);return [[{id:args[0]}]]}
   if(stmt.startsWith('select object_key from rc_profile_media')){assert.match(stmt,/for update/);const link=links.get(args.join('/'));return [link?[link]:[]]}
   if(stmt.startsWith('insert into rc_profile_media')){
    assert.ok(args.every(x=>!Buffer.isBuffer(x)));
    const [id,kind,mime,object_key,byte_length]=args;
    links.set(id+'/'+kind,{mime,object_key,byte_length});return [{affectedRows:1}];
   }
   if(stmt.startsWith('delete from rc_profile_media')){links.delete(args.join('/'));return [{affectedRows:1}]}
   if(stmt.startsWith('delete from rc_avatars')){legacy.delete(args[0]);return [{affectedRows:1}]}
   if(stmt.includes('from rc_profile_media pm join users u')){
    assert.match(stmt,/f.accepted/);assert.match(stmt,/from rc_groups g join members mine/);
    const [id,kind,actor]=args,row=links.get(id+'/'+kind);
    return [allowed(actor,id)&&row?[row]:[]];
   }
   if(stmt.includes('from rc_avatars a where')){
    const [id,actor]=args;return [allowed(actor,id)&&legacy.has(id)?[{mime:'image/png',content:legacy.get(id)}]:[]];
   }
   if(stmt.includes('from users u left join rc_profiles p')){
    assert.match(stmt,/from rc_groups g join members mine/);
    const [id,actor]=args;return [allowed(actor,id)?[profile(id)]:[]];
   }
   throw Error('Unexpected SQL '+stmt);
  }
 };
 const blob={
  async put(key,data,opts){assert.equal(opts.access,'private');assert.equal(opts.token,env.BLOB_READ_WRITE_TOKEN);assert.match(key,/^restcord\/profiles\/(avatar|banner)\/[a-f0-9]{48}$/);objects.set(key,Buffer.from(data));},
  async get(key,opts){assert.equal(opts.access,'private');reads.push(key);const data=objects.get(key);return data?{statusCode:200,blob:{size:data.length},headers:new Headers(),stream:new ReadableStream({start(c){c.enqueue(data);c.close()}})}:null},
  async del(key,opts){assert.equal(opts.token,env.BLOB_READ_WRITE_TOKEN);objects.delete(key)}
 };
 const context=createContext({Buffer,URL,AbortSignal,fetch:fakeFetch,crypto:webcrypto,console:{error(...args){if(process.env.RESTCORD_TEST_DEBUG)console.error(...args)}},process:{env:{...env,SMTP_USER:'test@example.invalid',SMTP_PASS:'fixture',...settings}}});
 const exposed={
  'mysql2/promise':{default:{createPool:()=>raw}},nodemailer:{default:{createTransport:()=>({sendMail:async()=>{}})}},'web-push':{default:{}},
  '@vercel/functions':{waitUntil(p){deferred.push(p)}},'@vercel/blob':blob
 };
 const module=new SourceTextModule(source,{context});
 await module.link(async name=>{
  const exports=exposed[name]||await import(name);
  return new SyntheticModule(Object.keys(exports),function(){for(const [k,v] of Object.entries(exports))this.setExport(k,v)},{context});
 });
 await module.evaluate();
 async function req(method,actor,extra){
  const res=new Response(),finished=new Promise((resolve,reject)=>{res.once('finish',resolve);res.once('error',reject)});
  await module.namespace.default({method,headers:actor?{cookie:cookies.get(actor)}:{},...extra},res);await finished;
  return res;
 }
 const post=(actor,action,data={})=>req('POST',actor,{body:{action,...data}});
 const get=(actor,query)=>req('GET',actor,{query});
 return {post,get,objects,reads,deferred,lookups,setFriend:value=>value?friends.add(pair(alice,bob)):friends.delete(pair(alice,bob))};
}

test('profile pictures use private Blob and retain legacy read, while banners respect access',async()=>{
 const f=await harness();
 assert.deepEqual((await f.get(alice,{avatar:alice})).bytes,media);
 assert.equal((await f.post(alice,'setAvatar',{attachment})).statusCode,200);
 const avatarKey=[...f.objects.keys()][0];
 assert.equal((await f.post(alice,'setBanner',{attachment})).statusCode,200);
 assert.equal(f.objects.size,2);
 const profile=(await f.post(bob,'profile',{id:alice})).body.profile;
 assert.equal(profile.has_avatar,true);assert.equal(profile.has_banner,true);
 assert.deepEqual((await f.get(bob,{banner:alice})).bytes,media);
 const count=f.reads.length;
 assert.equal((await f.get(stranger,{banner:alice})).statusCode,404);
 assert.equal((await f.get(null,{banner:alice})).statusCode,401);
 assert.equal(f.reads.length,count);
 assert.equal((await f.post(alice,'setAvatar',{attachment})).statusCode,200);
 await Promise.all(f.deferred);
 assert.ok(!f.objects.has(avatarKey));assert.equal(f.objects.size,2);
 assert.equal((await f.post(alice,'setAvatar',{remove:true})).statusCode,200);
 assert.equal((await f.get(alice,{avatar:alice})).statusCode,404);
 assert.equal((await f.post(alice,'me')).body.user.has_avatar,false);
});
test('bad type and oversized normalized profile image are rejected before storage',async()=>{
 const f=await harness();
 assert.equal((await f.post(alice,'setBanner',{attachment:{...attachment,mime:'application/pdf'}})).statusCode,400);
 assert.equal((await f.post(alice,'setAvatar',{attachment:{...attachment,data:Buffer.alloc(2*1024*1024+1).toString('base64')}})).statusCode,400);
 assert.equal(f.objects.size,0);
});
test('old and new usernames are reserved permanently to same account and aliases resolve',async()=>{
 const f=await harness();
 assert.equal((await f.post(alice,'setUsername',{username:'  New.Handle  '})).body.username,'new.handle');
 assert.equal((await f.post(bob,'setUsername',{username:'ALICE'})).statusCode,409);
 assert.equal((await f.post(null,'signup',{username:'nEw.HanDle',email:'other@example.invalid',password:'eightchars'})).statusCode,409);
 assert.equal((await f.post(bob,'addFriend',{username:'  Alice '})).statusCode,200);
 assert.equal((await f.post(bob,'addFriend',{username:' NEW.Handle '})).statusCode,200);
 assert.deepEqual(f.lookups,['alice','new.handle']);
 assert.equal((await f.post(alice,'setUsername',{username:'Alice'})).statusCode,200);
 assert.equal((await f.post(bob,'setUsername',{username:'NEW.HANDLE'})).statusCode,409);
});
test('two accounts cannot claim the same new username',async()=>{
 const f=await harness();
 const result=await Promise.all([f.post(alice,'setUsername',{username:'Shared'}),f.post(bob,'setUsername',{username:' shared '})]);
 assert.deepEqual(result.map(x=>x.statusCode).sort(),[200,409]);
});
test('contact nicknames persist privately, honor acceptance, and clear to default',async()=>{
 const f=await harness();
 assert.equal((await f.post(alice,'setNickname',{id:stranger,nickname:'No'})).statusCode,403);
 assert.equal((await f.post(alice,'setNickname',{id:bob,nickname:'  Partner  '})).body.nickname,'Partner');
 const state=(await f.post(alice,'state')).body;
 assert.equal(state.friends[0].nickname,'Partner');
 assert.equal((await f.post(bob,'state')).body.friends[0].nickname,null);
 f.setFriend(false);
 assert.equal((await f.post(alice,'state')).body.friends[0].nickname,null);
 f.setFriend(true);
 assert.equal((await f.post(alice,'setNickname',{id:bob,nickname:' '})).body.nickname,null);
 assert.equal((await f.post(alice,'state')).body.friends[0].username,'bob');
});

test('TURN fallback issues authenticated, per-user, time-limited credentials only',async()=>{
 const secret='a secure test secret long enough';
 const h=await harness({RESTCORD_TURN_URLS:'turn:relay.example.invalid:3478?transport=udp,turns:relay.example.invalid:443?transport=tcp,https://not-a-turn.example.invalid',RESTCORD_TURN_SECRET:secret});
 assert.equal((await h.post(null,'voiceIce')).statusCode,401);
 const {body,statusCode,headers}=await h.post(alice,'voiceIce');
 assert.equal(statusCode,200);assert.equal(headers['cache-control'],'no-store');
 assert.equal(body.relay,true);assert.equal(body.expiresIn,14400);
 const turn=body.iceServers.find(r=>r.credential);assert.equal(turn.urls.length,2);
 const [expiry,id]=turn.username.split(':');
 assert.equal(id,alice);assert.ok(+expiry>Date.now()/1000+14390);
 assert.equal(turn.credential,createHmac('sha1',secret).update(turn.username).digest('base64'));
 assert.ok(!JSON.stringify(body).includes(secret));
 assert.notEqual((await h.post(bob,'voiceIce')).body.iceServers.find(r=>r.credential).username,turn.username);
});
test('Cloudflare TURN filters provider URLs and degrades gracefully if unavailable',async()=>{
 const config={CLOUDFLARE_TURN_KEY_ID:'fixture-key-1234',CLOUDFLARE_TURN_KEY_TOKEN:'server-key'};
 const good=await harness(config,async (url,opts)=>{
  assert.equal(String(url),'https://rtc.live.cloudflare.com/v1/turn/keys/fixture-key-1234/credentials/generate-ice-servers');
  assert.equal(opts.headers.Authorization,'Bearer server-key');assert.deepEqual(JSON.parse(opts.body),{ttl:14400,customIdentifier:alice});
  return {ok:true,json:async()=>({iceServers:[{urls:['turns:turn.cloudflare.com:443?transport=tcp','turn:bad.example.invalid:80'],username:'short-lived',credential:'password'}]})};
 });
 assert.deepEqual((await good.post(alice,'voiceIce')).body.iceServers[1].urls,['turns:turn.cloudflare.com:443?transport=tcp']);
 const bad=await harness(config,async()=>({ok:false,status:403}));
 assert.equal((await bad.post(alice,'voiceIce')).body.relay,false);
 assert.equal((await (await harness()).post(alice,'voiceIce')).body.relay,false);
});
