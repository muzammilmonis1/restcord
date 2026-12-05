// Run with node --experimental-vm-modules --test scripts/test-attachment-storage.mjs.
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { Writable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source=readFileSync(new URL('../api/rest.js',import.meta.url),'utf8');
const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',peer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const token='1'.repeat(64),tokenHash=createHash('sha256').update(token).digest('hex');
const cookie='rc_session='+token;
const file=Buffer.from('OggSunique test attachment');
const envDefaults={DB_HOST:'test.local',DB_NAME:'restcord',DB_USER:'test',DB_PASSWORD:'test',AUTH_SECRET:'s'.repeat(32),BLOB_READ_WRITE_TOKEN:'test-only-blob-token'};

class Response extends Writable {
 constructor(){super();this.headers={};this.statusCode=200;this.chunks=[]}
 _write(chunk,encoding,callback){this.chunks.push(Buffer.from(chunk));callback()}
 setHeader(key,val){this.headers[key.toLowerCase()]=val}
 status(code){this.statusCode=code;return this}
 send(value){this.end(value);return this}
 json(value){this.setHeader('Content-Type','application/json');return this.send(JSON.stringify(value))}
 get body(){return Buffer.concat(this.chunks)}
}

async function fixture(overrides={}){
 const sql=[],requests=[],objects=new Map();
 const state={allowed:true,putFails:false,metaFails:false,commitFails:false,forceFull:false,wrongRange:false,session:true,legacy:false,avatar:false,record:null,id:9,...overrides};
 const env={...envDefaults,...(state.env||{})};
 let staged=null, messagesSaved=0, inTx=false, savePending=false;
 const raw={
  on(){},async getConnection(){return raw},release(){},
  async query(stmt,args=[]){
   sql.push({stmt,args});
   if(/^SET /i.test(stmt)||/^(SELECT version|CREATE |INSERT IGNORE INTO rc_schema_version|INSERT IGNORE INTO rc_usernames)/i.test(stmt))return [[]];
   if(stmt==='begin'){inTx=true;staged=null;savePending=false;return [[]]}
   if(stmt==='rollback'){inTx=false;staged=null;savePending=false;return [[]]}
   if(stmt==='commit'){
    if(staged&&state.commitFails)throw Error('Commit outcome unknown');
    if(staged)state.record=staged;
    if(savePending)messagesSaved++;
    inTx=false;staged=null;savePending=false;
    return [[]];
   }
   if(stmt.includes('from sessions s join users u')){
    assert.equal(args.at(-1),tokenHash);
    return [state.session?[{id:actor,username:'owner',allowed:state.allowed}]:[]];
   }
   if(stmt.startsWith('INSERT INTO limits'))return [{affectedRows:1}];
   if(stmt.startsWith('SELECT count FROM limits'))return [[{count:1}]];
   if(stmt.startsWith('select initiator,guest from rc_calls'))return [state.room?[state.room]:[]];
   if(stmt.startsWith('insert into call_signals'))return [{affectedRows:1}];
   if(stmt.startsWith('select 1 from members'))return [state.member?[{uid:actor}]:[]];
   if(stmt.startsWith('select g.server from rc_groups'))return [state.member?[{server:peer}]:[]];
   if(stmt.startsWith('select call_id,host from rc_group_voice'))return [state.group?[state.group]:[]];
   if(stmt.startsWith('select uid,lease from rc_group_voice_people'))return [state.people||[]];
   if(stmt.startsWith('update rc_group_voice_people set lease=')){
    assert.ok(inTx);
    assert.deepEqual([...args.slice(1)],[state.group.call_id,actor,state.people[0].lease]);
    state.people[0].lease=args[0];
    return [{affectedRows:1}];
   }
   if(stmt.startsWith('select p.uid,p.lease,u.username'))return [state.people||[]];
   if(stmt.includes('from rc_group_voice_signals'))return [[]];
   if(stmt.startsWith('insert into messages')){if(inTx)savePending=true;else messagesSaved++;return [{insertId:state.id}]}
   if(stmt.startsWith('insert into rc_media_objects')){
    assert.ok(inTx);
    if(state.metaFails)throw Error('Metadata write failed');
    const [id,mime,filename,object_key,byte_length]=args;
    assert.equal(typeof id,'string');assert.equal(id,String(state.id));
    assert.ok(args.every(x=>!Buffer.isBuffer(x)));
    staged={mime,filename,object_key,byte_length};
    return [{affectedRows:1}];
   }
   if(stmt.includes('from rc_media_objects o join messages m')||stmt.includes('from rc_media a join messages m')){
    assert.match(stmt,/ch.id=m.channel and mem.uid=\?/);
    assert.match(stmt,/m.recipient=\? or m.sender=\?/);
    assert.match(stmt,/greatest\(m.sender,m.recipient\) and f.accepted/);
    assert.deepEqual([...args],[String(state.id),actor,actor,actor]);
    const row=stmt.includes('rc_media_objects')?state.record:state.legacy?{mime:'audio/ogg',filename:'older.ogg',content:file}:null;
    return [state.allowed&&row?[row]:[]];
   }
   if(stmt.includes('from rc_avatars a where'))return [state.avatar?[{mime:'image/png',content:file}]:[]];
   if(stmt.startsWith('select p.endpoint_hash'))return [[]];
   if(stmt.includes('left join rc_media_objects')){
    assert.match(stmt,/coalesce\(o.mime,a.mime\) AS media_mime/);
    assert.match(stmt,/coalesce\(o.filename,a.filename\) AS media_name/);
    assert.match(stmt,/o.byte_length AS media_size/);
    return [state.record?[{id:String(state.id),media_mime:state.record.mime,media_name:state.record.filename,media_size:state.record.byte_length}]:[]];
   }
   throw Error('Unexpected test SQL: '+stmt);
  }
 };
 const blob={
  async put(key,data,opts){
   assert.equal(opts.access,'private');assert.equal(opts.token,envDefaults.BLOB_READ_WRITE_TOKEN);
   assert.match(key,/^restcord\/attachments\/[a-f0-9]{48}$/);
   requests.push({action:'put',key,opts});
   if(state.putFails)throw Error('provider down');
   objects.set(key,Buffer.from(data));
  },
  async get(key,opts){
   assert.equal(opts.access,'private');assert.equal(opts.token,envDefaults.BLOB_READ_WRITE_TOKEN);
   requests.push({action:'get',key,opts});
   const bytes=objects.get(key);
   if(!bytes)return null;
   let sent=bytes;const headers=new Headers();
   if(opts.headers?.Range&&!state.forceFull){
    const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range);
    sent=bytes.subarray(Number(start),Number(end)+1);
    headers.set('content-range',state.wrongRange?'bytes 0-0/'+bytes.length:'bytes '+start+'-'+end+'/'+bytes.length);
   }
   return {statusCode:200,headers,blob:{size:sent.length},stream:new ReadableStream({start(c){c.enqueue(sent.subarray(0,2));c.enqueue(sent.subarray(2));c.close()}})};
  },
  async del(key,opts){assert.equal(opts.token,envDefaults.BLOB_READ_WRITE_TOKEN);requests.push({action:'del',key});objects.delete(key)}
 };
 const ctx=createContext({Buffer,URL,crypto:webcrypto,console:{error(){}},process:{env}});
 const mods={
  'mysql2/promise':{default:{createPool:()=>raw}},nodemailer:{default:{}},'web-push':{default:{}},'@vercel/functions':{waitUntil(){}},
  '@vercel/blob':blob
 };
 const m=new SourceTextModule(source,{context:ctx});
 await m.link(async name=>{
  const exposed=mods[name]||await import(name);
  return new SyntheticModule(Object.keys(exposed),function(){for(const [key,value] of Object.entries(exposed))this.setExport(key,value)},{context:ctx});
 });
 await m.evaluate();
 async function request(args={}){
  const res=new Response(),finished=new Promise((resolve,reject)=>{res.once('finish',resolve);res.once('error',reject)});
  await m.namespace.default({method:'GET',query:{media:String(state.id)},headers:{cookie},...args},res);await finished;
  return res;
 }
 const post=(action,detail={})=>request({method:'POST',query:{},body:{action,id:peer,kind:'dm',...detail}});
 const attachment={mime:'audio/ogg',name:'voice.ogg',data:file.toString('base64')};
 return {request,post,attachment,sql,requests,state,objects,saved:()=>messagesSaved};
}

test('new attachments use private objects and only write metadata to MySQL',async()=>{
 const f=await fixture();const r=await f.post('send',{attachment:f.attachment});assert.equal(r.statusCode,200);
 assert.equal(f.saved(),1);assert.deepEqual(f.objects.get(f.state.record.object_key),file);
 assert.equal(f.state.record.byte_length,file.length);
 assert.ok(!f.sql.some(x=>x.stmt.startsWith('insert into rc_media ')));
 const messages=await f.post('messages');assert.equal(messages.statusCode,200);
 assert.deepEqual(JSON.parse(messages.body).messages,[{id:'9',media_mime:'audio/ogg',media_name:'voice.ogg',media_size:file.length}]);
 const read=await f.request();assert.equal(read.statusCode,200);assert.deepEqual(read.body,file);
 assert.equal(read.headers['cache-control'],'no-store');assert.equal(read.headers['cross-origin-resource-policy'],'same-origin');
});
test('no session or conversation access denies file reads before contacting storage',async()=>{
 const f=await fixture();await f.post('send',{attachment:f.attachment});
 const noCookie=await f.request({headers:{}});assert.equal(noCookie.statusCode,401);
 f.state.session=false;assert.equal((await f.request()).statusCode,401);
 f.state.session=true;f.state.allowed=false;assert.equal((await f.request()).statusCode,404);
 assert.deepEqual(f.requests.map(r=>r.action),['put']);
});
test('legacy attachments remain readable without a Blob token',async()=>{
 const f=await fixture({legacy:true,env:{BLOB_READ_WRITE_TOKEN:undefined}});
 const r=await f.request({headers:{cookie,range:'bytes=-4'}});assert.equal(r.statusCode,206);assert.deepEqual(r.body,file.subarray(-4));
 assert.deepEqual(f.requests,[]);
});
test('audio byte ranges work with provider range, and with a full provider response',async()=>{
 for(const forceFull of [false,true]){
  const f=await fixture({forceFull});await f.post('send',{attachment:f.attachment});
  const r=await f.request({headers:{cookie,range:'bytes=2-6'}});
  assert.equal(r.statusCode,206);assert.equal(r.headers['content-range'],'bytes 2-6/'+file.length);
  assert.deepEqual(r.body,file.subarray(2,7));
  assert.equal(f.requests.at(-1).opts.headers.Range,'bytes=2-6');
  const invalid=await f.request({headers:{cookie,range:'bytes=999-1000'}});
  assert.equal(invalid.statusCode,416);assert.equal(invalid.headers['content-range'],'bytes */'+file.length);
  assert.equal(f.requests.length,2);
 }
});
test('missing token and upload failure fail closed, without breaking text messages',async()=>{
 for(const overrides of [{env:{BLOB_READ_WRITE_TOKEN:undefined}},{putFails:true}]){
  const f=await fixture(overrides);const r=await f.post('send',{attachment:f.attachment});assert.equal(r.statusCode,503);
  assert.equal(f.saved(),0);assert.equal(f.objects.size,0);
  assert.equal((await f.post('send',{body:'plain text'})).statusCode,200);assert.equal(f.saved(),1);
 }
});
test('confirmed metadata failure cleans up the staged object, ambiguous commit keeps it',async()=>{
 for(const overrides of [{metaFails:true},{commitFails:true}]){
  const f=await fixture(overrides);assert.equal((await f.post('send',{attachment:f.attachment})).statusCode,500);
  assert.equal(f.objects.size,overrides.commitFails?1:0);
  assert.deepEqual(f.requests.map(r=>r.action),overrides.commitFails?['put']:['put','del']);
 }
});


test('direct recovery confirms room participants and enforces host/guest signaling',async()=>{
 const callId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',epoch='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 const f=await fixture({room:{initiator:actor,guest:peer}});
 const first=await f.post('callStatus',{callId});
 assert.deepEqual(JSON.parse(first.body),{active:true,host:true});
 const offer=await f.post('callSignal',{callId,signal:'reoffer',payload:{epoch,sdp:{type:'offer',sdp:'v=0'}}});
 assert.equal(offer.statusCode,200);
 assert.equal((await f.post('callSignal',{callId,signal:'recover',payload:{epoch}})).statusCode,403);
 f.state.room={initiator:peer,guest:actor};
 assert.equal((await f.post('callSignal',{callId,signal:'recover',payload:{epoch}})).statusCode,200);
 assert.equal((await f.post('callSignal',{callId,signal:'reoffer',payload:{epoch,sdp:{type:'offer',sdp:'v=0'}}})).statusCode,403);
 assert.equal((await f.post('callSignal',{callId,signal:'reanswer',payload:{epoch:'bad'}})).statusCode,400);
 f.state.room=null;
 assert.equal(JSON.parse((await f.post('callStatus',{callId})).body).active,false);
 f.state.allowed=false;
 assert.equal((await f.post('callStatus',{callId})).statusCode,403);
});

test('group recovery rotates only the signed-in member’s current lease, never creates a call',async()=>{
 const room='cccccccc-cccc-4ccc-8ccc-cccccccccccc',previousLease='dddddddd-dddd-4ddd-8ddd-dddddddddddd',lease='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
 const f=await fixture({member:true,group:{call_id:room,host:actor},people:[{uid:actor,lease:previousLease}]});
 const params={op:'reconnect',call:room,previousLease,lease};
 const first=JSON.parse((await f.post('groupVoice',params)).body);
 assert.equal(first.call,room);assert.equal(first.people[0].lease,lease);
 assert.equal(JSON.parse((await f.post('groupVoice',params)).body).closed,true);
 f.state.group=null;
 assert.equal(JSON.parse((await f.post('groupVoice',params)).body).closed,true);
 f.state.member=false;
 assert.equal((await f.post('groupVoice',params)).statusCode,403);
 assert.equal(f.sql.filter(({stmt})=>stmt.startsWith('update rc_group_voice_people set lease=')).length,1);
 assert.ok(!f.sql.some(({stmt})=>stmt.startsWith('insert into rc_group_voice')));
});
