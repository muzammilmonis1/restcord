import mysql from 'mysql2/promise';
import nodemailer from 'nodemailer';
import webpush from 'web-push';
import { waitUntil } from '@vercel/functions';
import { put, get, del } from '@vercel/blob';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomBytes, randomInt, createHash, createHmac, createECDH, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive=promisify(scrypt), hash=s=>createHash('sha256').update(s).digest('hex');
const fail=(status,message)=>Object.assign(new Error(message),{status});
let pool, init, nextCallHistorySweep=0;
const schema=[
"CREATE TABLE IF NOT EXISTS users(id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, username VARCHAR(24) UNIQUE NOT NULL, email VARCHAR(254) UNIQUE NOT NULL, password VARCHAR(200) NOT NULL, verified BOOLEAN NOT NULL DEFAULT FALSE, code CHAR(64), expires DATETIME(3), sent DATETIME(3), attempts INT NOT NULL DEFAULT 0, created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS push_subscriptions(endpoint_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,subscription TEXT NOT NULL,updated DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE,INDEX(uid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS call_signals(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,caller CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,recipient CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,call_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,kind VARCHAR(12) NOT NULL,payload TEXT NOT NULL,created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),INDEX(recipient,id),INDEX(created),FOREIGN KEY(caller) REFERENCES users(id) ON DELETE CASCADE,FOREIGN KEY(recipient) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS rc_presence(uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,touched DATETIME(3) NOT NULL,INDEX(touched),FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS password_resets(uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,code CHAR(64) NOT NULL,expires DATETIME(3) NOT NULL,sent DATETIME(3) NOT NULL,attempts INT NOT NULL DEFAULT 0,FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE,INDEX(expires)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS sessions(token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, expires DATETIME(3) NOT NULL, FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE, INDEX(expires)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS friends(a CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,b CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,requester CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,accepted BOOLEAN NOT NULL DEFAULT FALSE,PRIMARY KEY(a,b),FOREIGN KEY(a) REFERENCES users(id) ON DELETE CASCADE,FOREIGN KEY(b) REFERENCES users(id) ON DELETE CASCADE,INDEX(b)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS servers(id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,name VARCHAR(60) NOT NULL,owner CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,invite VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin UNIQUE NOT NULL,FOREIGN KEY(owner) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS members(server CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,PRIMARY KEY(server,uid),FOREIGN KEY(server) REFERENCES servers(id) ON DELETE CASCADE,FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE,INDEX(uid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS channels(id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,server CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,name VARCHAR(40) NOT NULL,UNIQUE(server,name),FOREIGN KEY(server) REFERENCES servers(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS messages(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,sender CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,recipient CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,channel CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,body TEXT NOT NULL,created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),FOREIGN KEY(sender) REFERENCES users(id) ON DELETE CASCADE,FOREIGN KEY(recipient) REFERENCES users(id) ON DELETE CASCADE,FOREIGN KEY(channel) REFERENCES channels(id) ON DELETE CASCADE,INDEX(channel,id),INDEX(sender,recipient,id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS rc_media(message_id BIGINT UNSIGNED PRIMARY KEY, mime VARCHAR(80) NOT NULL, filename VARCHAR(100) NOT NULL, content MEDIUMBLOB NOT NULL, FOREIGN KEY(message_id) REFERENCES messages(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
"CREATE TABLE IF NOT EXISTS rc_media_objects(message_id BIGINT UNSIGNED PRIMARY KEY, mime VARCHAR(80) NOT NULL, filename VARCHAR(100) NOT NULL, object_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, byte_length INT UNSIGNED NOT NULL, FOREIGN KEY(message_id) REFERENCES messages(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
"CREATE TABLE IF NOT EXISTS rc_avatars(uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, mime VARCHAR(80) NOT NULL, content MEDIUMBLOB NOT NULL, FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
"CREATE TABLE IF NOT EXISTS rc_calls(id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, initiator CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, guest CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, expires DATETIME(3) NOT NULL, INDEX(expires)) ENGINE=InnoDB",

"CREATE TABLE IF NOT EXISTS rc_call_history(id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, caller CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, callee CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, started DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), answered DATETIME(3), finished DATETIME(3), outcome VARCHAR(10), callee_seen BOOLEAN NOT NULL DEFAULT FALSE, INDEX(caller,started,id), INDEX(callee,started,id), INDEX(callee,callee_seen,started), INDEX(started), FOREIGN KEY(caller) REFERENCES users(id) ON DELETE CASCADE, FOREIGN KEY(callee) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB",
"CREATE TABLE IF NOT EXISTS rc_groups(server CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, channel CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, FOREIGN KEY(server) REFERENCES servers(id) ON DELETE CASCADE, FOREIGN KEY(channel) REFERENCES channels(id) ON DELETE CASCADE) ENGINE=InnoDB",
"CREATE TABLE IF NOT EXISTS rc_group_voice(gid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, host CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, call_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, FOREIGN KEY(gid) REFERENCES rc_groups(server) ON DELETE CASCADE) ENGINE=InnoDB",
"CREATE TABLE IF NOT EXISTS rc_group_voice_people(call_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, lease CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, touched DATETIME(3) NOT NULL, PRIMARY KEY(call_id,uid), FOREIGN KEY(call_id) REFERENCES rc_group_voice(call_id) ON DELETE CASCADE, FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB",
"CREATE TABLE IF NOT EXISTS rc_group_voice_signals(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, call_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, src CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, src_lease CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, dest CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, dest_lease CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, kind VARCHAR(10) NOT NULL, payload TEXT NOT NULL, created DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX(call_id,dest,id), FOREIGN KEY(call_id) REFERENCES rc_group_voice(call_id) ON DELETE CASCADE) ENGINE=InnoDB",
"CREATE TABLE IF NOT EXISTS rc_profiles(uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, display_name VARCHAR(32) NOT NULL DEFAULT '', bio VARCHAR(190) NOT NULL DEFAULT '', presence VARCHAR(12) NOT NULL DEFAULT 'online', accent CHAR(7) NOT NULL DEFAULT '#6664d9', FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS rc_profile_media(uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, kind VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, mime VARCHAR(80) NOT NULL, object_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, byte_length INT UNSIGNED NOT NULL, PRIMARY KEY(uid,kind), FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
"CREATE TABLE IF NOT EXISTS rc_usernames(handle VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY, uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, INDEX(uid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
"CREATE TABLE IF NOT EXISTS rc_contact_nicknames(owner_uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, peer_uid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, nickname VARCHAR(32) NOT NULL, PRIMARY KEY(owner_uid,peer_uid), FOREIGN KEY(owner_uid) REFERENCES users(id) ON DELETE CASCADE, FOREIGN KEY(peer_uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
"CREATE TABLE IF NOT EXISTS limits(rate_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,count INT NOT NULL,until_at DATETIME(3) NOT NULL,INDEX(until_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
];
function adapter(raw){return {async query(sql,values=[]){const args=[];const text=sql.replace(/restcord\./g,'').replace(/::uuid/g,'').replace(/\$(\d+)/g,(_,n)=>{args.push(values[Number(n)-1]);return '?'});const [rows]=await raw.query(text,args);return Array.isArray(rows)?{rows,rowCount:rows.length}:{rows:[],rowCount:rows.affectedRows,insertId:String(rows.insertId)}},async connect(){const conn=await raw.getConnection();return {...adapter(conn),release:()=>conn.release()}}}}
async function db(){const {DB_HOST,DB_PORT,DB_NAME,DB_USER,DB_PASSWORD,DB_SSL,DB_SSL_CA,DB_SSL_MODE,AUTH_SECRET}=process.env;if(!DB_HOST||!DB_NAME||!DB_USER||!DB_PASSWORD||!AUTH_SECRET||AUTH_SECRET.length<32)throw fail(503,'RestCord database or authentication secret is not configured yet.');if(!pool){const raw=mysql.createPool({host:DB_HOST,port:Number(DB_PORT||3306),database:DB_NAME,user:DB_USER,password:DB_PASSWORD,charset:'utf8mb4_unicode_ci',timezone:'Z',connectionLimit:3,connectTimeout:8000,queueLimit:20,supportBigNumbers:true,bigNumberStrings:true,ssl:DB_SSL==='disabled'?undefined:{minVersion:'TLSv1.2',rejectUnauthorized:DB_SSL_MODE!=='required'||Boolean(DB_SSL_CA),...(DB_SSL_CA?{ca:DB_SSL_CA.replace(/\\n/g,'\n')}:{})}});raw.on('connection',conn=>{conn.query("SET time_zone = '+00:00'")});pool=adapter(raw)}if(!init)init=(async()=>{const c=await pool.connect();try{await c.query("SET time_zone = '+00:00'");let current=false;try{current=(await c.query("SELECT version FROM rc_schema_version WHERE version=11")).rowCount>0}catch(e){if(e.code!=='ER_NO_SUCH_TABLE')throw e}if(!current){for(const statement of schema)await c.query(statement);await c.query("CREATE TABLE IF NOT EXISTS rc_schema_version(version INT PRIMARY KEY) ENGINE=InnoDB");await c.query("INSERT IGNORE INTO rc_usernames(handle,uid) SELECT LOWER(TRIM(username)),id FROM users");await c.query("INSERT IGNORE INTO rc_schema_version(version) VALUES(11)")}}finally{c.release()}})().catch(e=>{init=null;throw e});await init;return pool}
const uid=()=>crypto.randomUUID(), validId=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const emailOf=s=>String(s||'').trim().toLowerCase(), nameOf=s=>typeof s==='string'?s.trim().toLowerCase():'';
const validUsername=s=>/^[a-z0-9_.]{3,24}$/.test(s);
const profileFlags=(alias)=>", (exists(select 1 from rc_profile_media pm where pm.uid="+alias+".id and pm.kind='avatar') or exists(select 1 from rc_avatars la where la.uid="+alias+".id)) as has_avatar, exists(select 1 from rc_profile_media pm where pm.uid="+alias+".id and pm.kind='banner') as has_banner";
const PROFILE_ACCESS=(alias)=>"("+alias+".id=$1 or exists(select 1 from friends f where f.a=least($1,"+alias+".id) and f.b=greatest($1,"+alias+".id) and f.accepted) or exists(select 1 from rc_groups g join members mine on mine.server=g.server join members theirs on theirs.server=g.server where mine.uid=$1 and theirs.uid="+alias+".id))";
async function reserveUsername(t,name,id){
 // Deliberately no cascading FK: reserved handles remain bound to this immutable account ID.
 await t.query('insert into rc_usernames(handle,uid) values($1,$2) on duplicate key update uid=rc_usernames.uid',[name,id]);
 const r=(await t.query('select uid from rc_usernames where handle=$1 for update',[name])).rows[0];
 if(!r||r.uid!==id)throw fail(409,'That username is already reserved.');
}
const otpHash=(email,code)=>createHmac('sha256',process.env.AUTH_SECRET).update(email+':'+code).digest('hex');
async function passwordHash(p){const salt=randomBytes(16).toString('hex');return salt+':'+(await derive(p,salt,64)).toString('hex')}
async function checkPassword(p,stored){if(typeof p!=='string'||p.length>128)return false;const [salt,h]=stored.split(':');const b=await derive(p,salt,64);return timingSafeEqual(b,Buffer.from(h,'hex'))}
async function limit(c,key,max,seconds){const count=await tx(c,async t=>{await t.query("INSERT INTO limits(rate_key,count,until_at) VALUES($1,1,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL $2 SECOND)) ON DUPLICATE KEY UPDATE count=IF(until_at<UTC_TIMESTAMP(3),1,count+1),until_at=IF(until_at<UTC_TIMESTAMP(3),VALUES(until_at),until_at)",[key,seconds]);return (await t.query("SELECT count FROM limits WHERE rate_key=$1",[key])).rows[0].count});if(count>max)throw fail(429,'Too many attempts. Try again later.')}
function restcordAccountEmail(code,purpose='verification'){
 if(!/^\d{6}$/.test(code))throw Error('Invalid account email code.');
 const reset=purpose==='password reset';
 const subject=reset?'Reset your RestCord password':'Verify your RestCord email';
 const action=reset?'Enter this code on the RestCord password reset page.':'Enter this code on the RestCord verification screen.';
 const ignore=reset?'If you did not request a password reset, you can ignore this email. Your password has not changed.':'If you did not create a RestCord account, you can ignore this email.';
 const safety='This code expires in 10 minutes. Do not share it with anyone.';
 const text=[subject,action,code,safety,ignore,'RestCord'].join('\n\n');
 const html=`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f7f8;color:#15252c">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:540px;background:#ffffff;border:1px solid #dbe6e9;border-radius:14px">
<tr><td style="padding:28px;font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#15252c">
<p style="margin:0 0 12px;color:#19584d;font-size:14px;font-weight:bold">RestCord</p>
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">${subject}</h1>
<p style="margin:0 0 16px">${action}</p>
<p style="margin:0 0 16px;background:#eff8f5;border:1px solid #d3e8e1;border-radius:8px;text-align:center;padding:16px 12px"><strong style="font-family:monospace;font-size:30px;letter-spacing:.14em">${code}</strong></p>
<p style="margin:0 0 20px">${safety}</p>
<p style="margin:0;padding-top:16px;border-top:1px solid #dbe6e9;color:#43555c;font-size:14px">${ignore}</p>
</td></tr></table></td></tr></table>
</body>
</html>`;
 return {subject,text,html};
}
async function send(email,code,purpose='verification'){
 const {SMTP_HOST='smtp.gmail.com',SMTP_PORT='465',SMTP_USER,SMTP_PASS}=process.env;
 if(!SMTP_USER||!SMTP_PASS)throw fail(503,'Account email is not configured yet.');
 const port=Number(SMTP_PORT||465);
 // Keep the sender aligned with the authenticated SMTP identity unless an operator configured an authorized From.
 const from=process.env.SMTP_FROM||{name:'RestCord',address:SMTP_USER};
 const transport=nodemailer.createTransport({host:SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:{user:SMTP_USER,pass:SMTP_PASS},connectionTimeout:8000,greetingTimeout:8000,socketTimeout:10000,disableUrlAccess:true,disableFileAccess:true});
 try{
  const result=await transport.sendMail({from,to:{address:email},...restcordAccountEmail(code,purpose)});
  if(result?.accepted?.length===0)throw Error('SMTP rejected the recipient.');
 }catch{throw fail(502,'Could not deliver your account email. Please try again.')}
}
async function issue(c,u){if(u.sent&&Date.now()-new Date(u.sent).getTime()<60000)throw fail(429,'Wait 60 seconds before requesting another code.');const code=String(randomInt(100000,1000000));await c.query("update restcord.users set code=$1,expires=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE),sent=UTC_TIMESTAMP(3),attempts=0 where id=$2",[otpHash(u.email,code),u.id]);await send(u.email,code)}
function cookie(token,age){return 'rc_session='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age}
async function session(c,res,u){const token=randomBytes(32).toString('hex');await c.query("insert into restcord.sessions values($1,$2,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 DAY))",[hash(token),u.id]);res.setHeader('Set-Cookie',cookie(token,2592000));return {id:u.id,username:u.username,email:u.email,has_avatar:Boolean(u.has_avatar),has_banner:Boolean(u.has_banner)}}
function vapid(){
const ec=createECDH('prime256v1');let n=0;while(true){try{ec.setPrivateKey(createHmac('sha256',process.env.AUTH_SECRET).update('restcord-webpush-v1:'+n++).digest());break}catch{}}
return {subject:'https://restcord-muzammilmonis1.vercel.app',publicKey:ec.getPublicKey().toString('base64url'),privateKey:ec.getPrivateKey().toString('base64url')};
}
function validSubscription(s){try{const u=new URL(s.endpoint),h=u.hostname;return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&s.endpoint.length<=2048&&(h==='fcm.googleapis.com'||h==='updates.push.services.mozilla.com'||h==='web.push.apple.com'||h.endsWith('.push.apple.com')||h.endsWith('.notify.windows.com'))&&/^[A-Za-z0-9_-]{87}$/.test(s.keys?.p256dh||'')&&/^[A-Za-z0-9_-]{22}$/.test(s.keys?.auth||'')}catch{return false}}
function defer(p){waitUntil(p.catch(e=>console.error('RestCord async task:',e.code||e.name)))}
async function sendPush(c,where,params,payload,ttl=90){const rows=(await c.query('select p.endpoint_hash,p.subscription from push_subscriptions p '+where+' and not exists(select 1 from rc_presence rp where rp.uid=p.uid and rp.touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 SECOND))',params)).rows;const details=vapid();for(let i=0;i<rows.length;i+=20)await Promise.allSettled(rows.slice(i,i+20).map(async r=>{try{const s=JSON.parse(r.subscription);if(!validSubscription(s))return;await webpush.sendNotification(s,JSON.stringify(payload),{vapidDetails:details,TTL:ttl,urgency:'high',timeout:5000})}catch(e){if(e.statusCode===404||e.statusCode===410)await c.query('delete from push_subscriptions where endpoint_hash=$1',[r.endpoint_hash]);else console.error('RestCord push failed:',e.statusCode||e.code||e.name)}}))}
async function signals(c,id,after){const cursor=/^\d{1,20}$/.test(String(after))?String(after):'0';return (await c.query("select s.id,s.caller,s.call_id,s.kind,s.payload,u.username from call_signals s join users u on u.id=s.caller where s.recipient=$1 and s.id>$2 and s.created>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 65 SECOND) and (s.kind<>'offer' or exists(select 1 from rc_calls r where r.id=s.call_id and r.expires>UTC_TIMESTAMP(3))) order by s.id asc limit 100",[id,cursor])).rows.map(x=>({...x,payload:JSON.parse(x.payload)}))}
const screenSignals=new Set(['scrOffer','scrAnswer','scrIce','scrStop']);
function directCallDescription(kind,payload){
 const text=payload?.sdp?.sdp;
 if(payload?.video!==undefined&&typeof payload.video!=='boolean')throw fail(400,'Invalid video-call flag.');
 if(payload?.sdp?.type!==kind||typeof text!=='string'||!/^v=0(?:\r?\n)/.test(text)||text.length>12500)throw fail(400,'Invalid call description.');
 const media=[...text.matchAll(/^m=([^\s]+) /gm)].map(x=>x[1]),video=payload.video===true;
 if(media.length!==(video?2:1)||media.filter(x=>x==='audio').length!==1||media.filter(x=>x==='video').length!==(video?1:0)||media.some(x=>!['audio','video'].includes(x)))throw fail(400,'Call media does not match the requested call type.');
 return {...payload,video};
}
function screenPayload(kind,p){
 if(!validId(p?.share))throw fail(400,'Invalid screen-share ID.');
 if(kind==='scrStop')return {share:p.share};
 if(kind==='scrIce'){
  const x=p.candidate;
  if(typeof x?.candidate!=='string'||!x.candidate.startsWith('candidate:')||x.candidate.length>2000||
     (x.sdpMid!=null&&(typeof x.sdpMid!=='string'||!/^[a-zA-Z0-9_-]{1,32}$/.test(x.sdpMid)))||
     (x.sdpMLineIndex!=null&&(!Number.isInteger(x.sdpMLineIndex)||x.sdpMLineIndex<0||x.sdpMLineIndex>1))||
     (x.sdpMid==null&&x.sdpMLineIndex==null)||
     (x.usernameFragment!=null&&(typeof x.usernameFragment!=='string'||!/^[a-zA-Z0-9+/]{1,256}$/.test(x.usernameFragment))))throw fail(400,'Invalid screen-share candidate.');
  const candidate={candidate:x.candidate,sdpMid:x.sdpMid??null,sdpMLineIndex:x.sdpMLineIndex??null};
  if(x.usernameFragment!=null)candidate.usernameFragment=x.usernameFragment;
  return {share:p.share,candidate};
 }
 const offer=kind==='scrOffer',type=offer?'offer':'answer',text=p.sdp?.sdp;
 if(p.sdp?.type!==type||typeof text!=='string'||!/^v=0(?:\r?\n)/.test(text)||text.length>12500)throw fail(400,'Invalid screen-share description.');
 const sections=[],lines=text.split(/\r?\n/);let section;
 for(const line of lines){
  if(line.startsWith('m=')){const m=/^m=(audio|video) ([0-9]{1,5}) [A-Z/0-9]+ /.exec(line);if(!m)throw fail(400,'Invalid screen-share media.');section={type:m[1],port:Number(m[2]),directions:[]};sections.push(section)}
  else if(section&&/^a=(sendonly|recvonly|sendrecv|inactive)$/.test(line))section.directions.push(line.slice(2));
 }
 if(sections.length>2||sections.filter(x=>x.type==='video').length!==1||sections[0]?.port===0||
    sections.some(x=>x.directions.length!==1||(offer?x.directions[0]!=='sendonly':!['recvonly','inactive'].includes(x.directions[0])))||
    !sections.some(x=>x.type==='video'&&x.port>0&&x.directions[0]===(offer?'sendonly':'recvonly')))throw fail(400,'Screen shares must be one-way video with optional audio.');
 return {share:p.share,sdp:{type,sdp:text}};
}
const voiceStun=Object.freeze([{urls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478']}]);
const turnTtl=4*60*60;
const turnUrl=/^turns?:[a-z0-9.-]+(?::[0-9]{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
function turnConfigured(env=process.env){
 return Boolean((env.RESTCORD_TURN_URLS&&env.RESTCORD_TURN_SECRET)||(env.CLOUDFLARE_TURN_KEY_ID&&env.CLOUDFLARE_TURN_KEY_TOKEN));
}
async function voiceIce(id,env=process.env,request=fetch){
 const base={iceServers:voiceStun,relay:false,expiresIn:40};
 // Server-side shared secret never leaves the backend; only per-user, time-bound credentials do.
 if(env.RESTCORD_TURN_URLS&&env.RESTCORD_TURN_SECRET){
  const urls=env.RESTCORD_TURN_URLS.split(',').map(x=>x.trim()).filter(x=>turnUrl.test(x)).slice(0,8);
  if(urls.length&&env.RESTCORD_TURN_SECRET.length>=32){
   const username=(Math.floor(Date.now()/1000)+turnTtl)+':'+id;
   const credential=createHmac('sha1',env.RESTCORD_TURN_SECRET).update(username).digest('base64');
   return {iceServers:[...voiceStun,{urls,username,credential}],relay:true,expiresIn:turnTtl};
  }
 }
 if(/^[a-zA-Z0-9_-]{12,128}$/.test(env.CLOUDFLARE_TURN_KEY_ID||'')&&env.CLOUDFLARE_TURN_KEY_TOKEN){
  try{
   const response=await request('https://rtc.live.cloudflare.com/v1/turn/keys/'+env.CLOUDFLARE_TURN_KEY_ID+'/credentials/generate-ice-servers',{method:'POST',headers:{Authorization:'Bearer '+env.CLOUDFLARE_TURN_KEY_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({ttl:turnTtl,customIdentifier:id}),signal:AbortSignal.timeout(3500)});
   if(!response.ok)return base;
   const result=await response.json();
   const relays=(Array.isArray(result.iceServers)?result.iceServers:[]).flatMap(x=>{
    const urls=(Array.isArray(x?.urls)?x.urls:[x?.urls]).filter(u=>typeof u==='string'&&turnUrl.test(u)&&/:turn\.cloudflare\.com(?=[:?]|$)/i.test(u));
    return urls.length&&typeof x.username==='string'&&x.username&&typeof x.credential==='string'&&x.credential?[{urls,username:x.username,credential:x.credential}]:[];
   });
   if(relays.length)return {iceServers:[...voiceStun,...relays],relay:true,expiresIn:turnTtl};
  }catch{}
 }
 return base;
}
const safeUser=u=>({id:u.id,username:u.username,email:u.email,has_avatar:Boolean(u.has_avatar),has_banner:Boolean(u.has_banner)});
async function tx(c,fn){const conn=await c.connect();try{await conn.query('begin');const r=await fn(conn);await conn.query('commit');return r}catch(e){await conn.query('rollback');throw e}finally{conn.release()}}
const sessionToken=req=>(req.headers.cookie||'').match(/(?:^|;\s*)rc_session=([a-f0-9]{64})(?:;|$)/)?.[1];
const MAX_MEDIA=2*1024*1024;
function decodeMedia(input,avatar=false){
 const mime=String(input?.mime||'').toLowerCase().split(';')[0];
 const max=MAX_MEDIA, raw=input?.data;
 if(typeof raw!=='string'||!raw.length||raw.length>4*Math.ceil(max/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw fail(400,'Unsupported or oversized attachment.');
 const bytes=Buffer.from(raw,'base64');if(bytes.length>max||bytes.toString('base64')!==raw)throw fail(400,'Invalid attachment.');
 const is=(prefix,offset=0)=>bytes.subarray(offset,offset+prefix.length).toString('latin1')===prefix;
 const img={'image/jpeg':bytes[0]===255&&bytes[1]===216&&bytes[2]===255,'image/png':is('\x89PNG\r\n\x1a\n'),'image/webp':is('RIFF')&&is('WEBP',8)};
 const audio={'audio/webm':is('\x1a\x45\xdf\xa3'),'audio/ogg':is('OggS'),'audio/mp4':is('ftyp',4)};
 if(img[mime]!==true&&(avatar||(audio[mime]!==true&&!(mime==='application/pdf'&&is('%PDF-')))))throw fail(400,'Choose a valid JPG, PNG, WebP, PDF or supported voice note.');
 const name=String(input.name||'Attachment').replace(/[^a-z0-9_. ()-]/gi,'_').slice(0,100)||'Attachment';
 return {mime,bytes,name};
}
const MEDIA_ACCESS='((m.channel is not null and exists(select 1 from channels ch join members mem on mem.server=ch.server where ch.id=m.channel and mem.uid=$1)) or (m.channel is null and (m.recipient=$1 or m.sender=$1) and exists(select 1 from friends f where f.a=least(m.sender,m.recipient) and f.b=greatest(m.sender,m.recipient) and f.accepted)))';
const mediaObjectKey=/^restcord\/(?:attachments|profiles\/(?:avatar|banner))\/[a-f0-9]{48}$/;
const profileObjectKey=/^restcord\/profiles\/(?:avatar|banner)\/[a-f0-9]{48}$/;
function storageOptions(){
 const token=process.env.BLOB_READ_WRITE_TOKEN;
 if(!token)throw fail(503,'File storage is not available yet. Text messages still work.');
 return {access:'private',token};
}
async function storeMessageFile(c,save,file){
 const options=storageOptions(),key='restcord/attachments/'+randomBytes(24).toString('hex');let savedId;
 try{await put(key,file.bytes,{...options,contentType:file.mime,addRandomSuffix:false})}
 catch(e){console.error('RestCord file upload:',e.code||e.name);throw fail(503,'Could not store the attachment. Please try again.')}
 let bodyDone=false;
 try{
  await tx(c,async t=>{
   const saved=await save(t);savedId=saved.insertId;
   await t.query('insert into rc_media_objects(message_id,mime,filename,object_key,byte_length) values($1,$2,$3,$4,$5)',[saved.insertId,file.mime,file.name,key,file.bytes.length]);
   bodyDone=true;
  });
 }catch(e){
  // Do not delete after an ambiguous COMMIT outcome: a saved message may now reference the object.
  if(!bodyDone)try{await del(key,{token:options.token})}catch(cleanup){console.error('RestCord file cleanup:',cleanup.code||cleanup.name)}
  throw e;
 }
 return savedId;
}
async function cleanupProfileObject(key,token){
 if(!key||!profileObjectKey.test(key)||!token)return;
 try{await del(key,{token})}catch(e){console.error('RestCord profile media cleanup:',e.code||e.name)}
}
async function storeProfileMedia(c,id,kind,file){
 const options=file?storageOptions():null;
 const key=file?'restcord/profiles/'+kind+'/'+randomBytes(24).toString('hex'):null;
 if(file)try{await put(key,file.bytes,{...options,contentType:file.mime,addRandomSuffix:false})}
 catch(e){console.error('RestCord profile media upload:',e.code||e.name);throw fail(503,'Could not store the profile image. Please try again.')}
 let oldKey,writeDone=false;
 try{await tx(c,async t=>{
  // Lock the account row even if no prior media exists, so first uploads and removals serialize.
  const owner=(await t.query('select id from users where id=$1 for update',[id])).rows[0];
  if(!owner)throw fail(401,'Sign in to continue.');
  oldKey=(await t.query('select object_key from rc_profile_media where uid=$1 and kind=$2 for update',[id,kind])).rows[0]?.object_key;
  if(file)await t.query('insert into rc_profile_media(uid,kind,mime,object_key,byte_length) values($1,$2,$3,$4,$5) on duplicate key update mime=values(mime),object_key=values(object_key),byte_length=values(byte_length)',[id,kind,file.mime,key,file.bytes.length]);
  else{
   await t.query('delete from rc_profile_media where uid=$1 and kind=$2',[id,kind]);
   if(kind==='avatar')await t.query('delete from rc_avatars where uid=$1',[id]);
  }
  writeDone=true;
 })}catch(e){
  if(key&&!writeDone)await cleanupProfileObject(key,options.token);
  throw e;
 }
 if(oldKey&&oldKey!==key)defer(cleanupProfileObject(oldKey,process.env.BLOB_READ_WRITE_TOKEN));
}
function resolveByteRange(value,total){
 const match=typeof value==='string'&&/^bytes=(\d*)-(\d*)$/.exec(value);
 if(!match||(!match[1]&&!match[2]))return null;
 const first=match[1]&&Number(match[1]),last=match[2]&&Number(match[2]);
 if((match[1]&&!Number.isSafeInteger(first))||(match[2]&&!Number.isSafeInteger(last)))return null;
 const start=match[1]?first:Math.max(0,total-last),end=match[1]&&match[2]?Math.min(total-1,last):total-1;
 return start>=0&&start<total&&end>=start?{start,end}:null;
}
async function* streamWindow(stream,range){
 let offset=0;
 for await(const bytes of stream){
  const start=Math.max(0,range.start-offset),end=Math.min(bytes.length,range.end+1-offset);
  if(start<end)yield bytes.subarray(start,end);
  offset+=bytes.length;
  if(offset>range.end)break;
 }
 if(offset<=range.end)throw Error('Attachment stream ended prematurely.');
}
async function readMedia(req,res){
 const token=sessionToken(req);if(!token)throw fail(401,'Sign in to continue.');
 const c=await db(),q=(s,v)=>c.query(s,v);
 const u=(await q('select u.id from sessions s join users u on u.id=s.uid where s.token=$1 and s.expires>UTC_TIMESTAMP(3) and u.verified',[hash(token)])).rows[0];
 if(!u)throw fail(401,'Sign in to continue.');
 const {avatar,banner,media}=req.query||{};let row;
 const kind=validId(avatar)?'avatar':validId(banner)?'banner':null,who=kind==='avatar'?avatar:banner;
 if(kind){
  row=(await q('select pm.mime,pm.object_key,pm.byte_length from rc_profile_media pm join users u on u.id=pm.uid where u.id=$2 and u.verified and pm.kind=$3 and '+PROFILE_ACCESS('u'),[u.id,who,kind])).rows[0];
  if(!row&&kind==='avatar'){
   // Grandfather the preexisting, slightly wider sharing rule for old avatars only.
   row=(await q('select a.mime,a.content from rc_avatars a where a.uid=$2 and (a.uid=$1 or exists(select 1 from friends f where f.a=least($1,a.uid) and f.b=greatest($1,a.uid) and f.accepted) or exists(select 1 from members mine join members theirs on theirs.server=mine.server where mine.uid=$1 and theirs.uid=a.uid))',[u.id,who])).rows[0];
  }
 }else if(typeof media==='string'&&/^\d{1,20}$/.test(media)){
  row=(await q('select o.mime,o.filename,o.object_key,o.byte_length from rc_media_objects o join messages m on m.id=o.message_id where m.id=$2 and '+MEDIA_ACCESS,[u.id,media])).rows[0];
  if(!row)row=(await q('select a.mime,a.filename,a.content from rc_media a join messages m on m.id=a.message_id where m.id=$2 and '+MEDIA_ACCESS,[u.id,media])).rows[0];
 }
 if(!row)throw fail(404,'File not found.');
 const total=row.object_key?Number(row.byte_length):row.content.length;
 if(row.object_key&&(!mediaObjectKey.test(row.object_key)||!Number.isSafeInteger(total)||total<1||total>MAX_MEDIA))throw fail(502,'Unable to load file.');
 const audio=row.mime.startsWith('audio/'),range=audio&&req.headers.range?resolveByteRange(req.headers.range,total):null;
 if(audio){
  res.setHeader('Accept-Ranges','bytes');
  if(req.headers.range&&!range){res.setHeader('Content-Range','bytes */'+total);return res.status(416).end();}
 }
 let source,sourceContainsOnlyRange=false;
 if(row.object_key){
  const options=storageOptions();let object;
  if(range)options.headers={Range:'bytes='+range.start+'-'+range.end};
  try{object=await get(row.object_key,options)}catch(e){console.error('RestCord file read:',e.code||e.name);throw fail(503,'File storage is temporarily unavailable. Please try again.')}
  if(!object||object.statusCode!==200||!object.stream)throw fail(404,'File not found.');
  const providerRange=object.headers?.get('content-range'),providerSize=object.blob?.size;
  sourceContainsOnlyRange=Boolean(range&&providerRange==='bytes '+range.start+'-'+range.end+'/'+total);
  const expected=sourceContainsOnlyRange?range.end-range.start+1:total;
  if((providerRange&&!sourceContainsOnlyRange)||(providerSize>0&&providerSize!==expected)){
   await object.stream.cancel().catch(()=>{});
   throw fail(502,'Unable to load file.');
  }
  source=Readable.fromWeb(object.stream);
 }
 res.setHeader('Content-Type',row.mime);res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 if(row.mime==='application/pdf')res.setHeader('Content-Disposition','attachment; filename="'+row.filename.replace(/[^a-z0-9_. ()-]/gi,'_')+'"');
 if(range)res.setHeader('Content-Range','bytes '+range.start+'-'+range.end+'/'+total);
 res.setHeader('Content-Length',String(range?range.end-range.start+1:total));
 if(!source)return res.status(range?206:200).send(range?row.content.subarray(range.start,range.end+1):row.content);
 res.status(range?206:200);
 try{await pipeline(range&&!sourceContainsOnlyRange?Readable.from(streamWindow(source,range)):source,res)}
 catch(e){if(e.code!=='ERR_STREAM_PREMATURE_CLOSE')console.error('RestCord file stream:',e.code||e.name)}
}
export default async function handler(req,res){
res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
if(req.method==='GET'&&req.query?.health==='1'){try{const c=await db();await c.query('SELECT 1');const tls=await c.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");const certificateVerified=process.env.DB_SSL!=='disabled'&&(process.env.DB_SSL_MODE!=='required'||Boolean(process.env.DB_SSL_CA));return res.status(200).json({database:'connected',encrypted:Boolean(tls.rows[0]?.Value),certificateVerified,smtpConfigured:Boolean(process.env.SMTP_USER&&process.env.SMTP_PASS)})}catch(e){console.error('RestCord database health:',e.code||e.name,String(e.message||'').replaceAll(process.env.DB_PASSWORD||'__none__','[redacted]').slice(0,300));return res.status(503).json({database:'unavailable',encrypted:false,certificateVerified:false,smtpConfigured:Boolean(process.env.SMTP_USER&&process.env.SMTP_PASS)})}}
if(req.method==='GET'&&(req.query?.media||req.query?.avatar||req.query?.banner)){try{return await readMedia(req,res)}catch(e){return res.status(e.status||500).json({error:e.status?e.message:'Unable to load file.'})}}
if(req.method!=='POST')return res.status(405).json({error:'POST required'});
if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return res.status(403).json({error:'Invalid origin'});
try{
const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{},a=b.action,c=await db(),q=(s,v)=>c.query(s,v),ip=hash(String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim());
let result;
if(a==='health'){await q('SELECT 1');return res.status(200).json({database:'connected',smtpConfigured:Boolean(process.env.SMTP_USER&&process.env.SMTP_PASS)})}
if(['signup','login','verify','resend','forgot','reset'].includes(a)){
const email=emailOf(b.email),p=b.password;
if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail(400,'Enter a valid email.');
await limit(c,'auth:'+ip,40,600);
await limit(c,'email:'+hash(email),15,600);
if(a==='forgot'){
await limit(c,'reset-mail:'+hash(email),5,3600);
const code=String(randomInt(100000,1000000));
const deliver=await tx(c,async t=>{
const u=(await t.query('select id from users where email=$1 and verified for update',[email])).rows[0];if(!u)return false;
const old=(await t.query('select sent from password_resets where uid=$1',[u.id])).rows[0];
if(old&&Date.now()-new Date(old.sent).getTime()<60000)return false;
await t.query('insert into password_resets(uid,code,expires,sent,attempts) values($1,$2,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE),UTC_TIMESTAMP(3),0) ON DUPLICATE KEY UPDATE code=VALUES(code),expires=VALUES(expires),sent=VALUES(sent),attempts=0',[u.id,otpHash('reset:'+email,code)]);return true;
});if(deliver){try{await send(email,code,'password reset')}catch(e){console.error('RestCord reset email delivery failed',e.status||e.name)}}result={sent:true};
}else if(a==='reset'){
if(typeof b.code!=='string'||!/^\d{6}$/.test(b.code)||typeof p!=='string'||p.length<8||p.length>128)throw fail(400,'Enter a six-digit code and a password of 8–128 characters.');
const newPassword=await passwordHash(p);
result=await tx(c,async t=>{
const u=(await t.query('select id from users where email=$1 and verified for update',[email])).rows[0];if(!u)return {invalid:true};
const r=(await t.query('select * from password_resets where uid=$1 for update',[u.id])).rows[0];if(!r||new Date(r.expires)<new Date()||r.attempts>=5)return {invalid:true};
if(!timingSafeEqual(Buffer.from(r.code,'hex'),Buffer.from(otpHash('reset:'+email,b.code),'hex'))){await t.query('update password_resets set attempts=attempts+1 where uid=$1',[u.id]);return {invalid:true}}
await t.query('update users set password=$1 where id=$2',[newPassword,u.id]);await t.query('delete from password_resets where uid=$1',[u.id]);await t.query('delete from sessions where uid=$1',[u.id]);return {ok:true};
});if(result.invalid)throw fail(400,'Invalid or expired code. Request another code if needed.');
}else if(a==='signup'){
const username=nameOf(b.username);
if(!validUsername(username)||typeof p!=='string'||p.length<8||p.length>128)throw fail(400,'Username: 3–24 letters, numbers, dots or underscores. Password: 8–128 characters.');
const pass=await passwordHash(p);
result=await tx(c,async t=>{const u={id:uid(),email,username};await reserveUsername(t,username,u.id);await t.query('insert into restcord.users(id,username,email,password) values($1,$2,$3,$4)',[u.id,username,email,pass]);await issue(t,u);return {verify:true,email}});
}else if(a==='login'){
const u=(await q('select u.*'+profileFlags('u')+' from restcord.users u where u.email=$1',[email])).rows[0];
if(!u||!await checkPassword(p,u.password))throw fail(401,'Incorrect email or password.');
result=u.verified?{user:await session(c,res,u)}:{verify:true,email};
}else if(a==='resend'){
result=await tx(c,async t=>{const u=(await t.query('select * from restcord.users where email=$1 for update',[email])).rows[0];if(u&&!u.verified){await issue(t,u)}return {sent:true}});
}else {
if(typeof b.code!=='string'||!/^\d{6}$/.test(b.code))throw fail(400,'Enter your six-digit code.');
result=await tx(c,async t=>{const u=(await t.query('select * from restcord.users where email=$1 for update',[email])).rows[0];if(!u||u.verified||!u.code||new Date(u.expires)<new Date()||u.attempts>=5)return {invalid:true};if(!timingSafeEqual(Buffer.from(u.code,'hex'),Buffer.from(otpHash(email,b.code),'hex'))){await t.query('update restcord.users set attempts=attempts+1 where id=$1',[u.id]);return {invalid:true}}await t.query('update restcord.users set verified=true,code=null,expires=null where id=$1',[u.id]);return {user:await session(t,res,u)}});
if(result.invalid)throw fail(400,'Invalid or expired code. Request a new one if needed.');
}
}else{
const token=(req.headers.cookie||'').match(/(?:^|;\s*)rc_session=([a-f0-9]{64})(?:;|$)/)?.[1];
if(!token)throw fail(401,'Sign in to continue.');
const access=validId(b.id)&&(['send','messages','callSignal','callStatus'].includes(a));const dmAccess=access&&(b.kind==='dm'||a==='callSignal'||a==='callStatus'),channelAccess=access&&b.kind==='channel'&&!dmAccess;
const accessSQL=dmAccess?', EXISTS(SELECT 1 FROM friends f WHERE f.a=LEAST(u.id,$2) AND f.b=GREATEST(u.id,$2) AND f.accepted) AS allowed':channelAccess?', EXISTS(SELECT 1 FROM channels ch JOIN members m ON m.server=ch.server WHERE ch.id=$2 AND m.uid=u.id) AS allowed':'';
const u=(await q('select u.id,u.username,u.email'+(a==='bootstrap'||a==='me'?profileFlags('u'):'')+accessSQL+' from sessions s join users u on u.id=s.uid where s.token=$1 and s.expires>UTC_TIMESTAMP(3) and u.verified',access?[hash(token),b.id]:[hash(token)])).rows[0];
if(!u)throw fail(401,'Session expired. Sign in again.');
const id=u.id, target=b.id;
const member=async server=>validId(server)&&(await q('select 1 from restcord.members where server=$1 and uid=$2',[server,id])).rowCount>0;
const friend=async other=>validId(other)&&(await q('select 1 from restcord.friends where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid) and accepted',[id,other])).rowCount>0;
if(a==='heartbeat'){await q('insert into rc_presence(uid,touched) values($1,UTC_TIMESTAMP(3)) on duplicate key update touched=UTC_TIMESTAMP(3)',[id]);result={ok:true}}
else if(a==='me')result={user:safeUser(u)};
else if(a==='voiceIce'){
 if(turnConfigured())await limit(c,'voice-ice:'+id,15,3600);
 result=await voiceIce(id);
}
else if(a==='profile'){
 const who=target??id;
 if(!validId(who))throw fail(400,'Invalid profile.');
 const p=(await q('select u.id,u.username,u.created,p.display_name,p.bio,p.presence,p.accent'+profileFlags('u')+' from users u left join rc_profiles p on p.uid=u.id where u.id=$2 and u.verified and '+PROFILE_ACCESS('u'),[id,who])).rows[0];
 if(!p)throw fail(404,'Profile not available.');
 result={profile:{...p,presence:who!==id&&p.presence==='invisible'?'offline':p.presence,has_avatar:Boolean(p.has_avatar),has_banner:Boolean(p.has_banner)}};
}
else if(a==='saveProfile'){
 const name=typeof b.name==='string'?b.name.normalize('NFC').trim():'',bio=typeof b.bio==='string'?b.bio.normalize('NFC').trim():'';
 const presence=b.presence,accent=String(b.accent||'').toLowerCase();
 if(name.length>32||bio.length>190||!['online','away','dnd','invisible'].includes(presence)||!/^#[0-9a-f]{6}$/.test(accent))throw fail(400,'Check your profile fields.');
 await limit(c,'profile:'+id,30,3600);
 await q('insert into rc_profiles(uid,display_name,bio,presence,accent) values($1,$2,$3,$4,$5) on duplicate key update display_name=values(display_name),bio=values(bio),presence=values(presence),accent=values(accent)',[id,name,bio,presence,accent]);result={ok:true};
}
else if(a==='setAvatar'||a==='setBanner'){
 const kind=a==='setAvatar'?'avatar':'banner';
 await limit(c,kind+':'+id,10,3600);
 await storeProfileMedia(c,id,kind,b.remove===true?null:decodeMedia(b.attachment,true));
 result={ok:true};
}
else if(a==='setUsername'){
 const username=nameOf(b.username);
 if(!validUsername(username))throw fail(400,'Use 3–24 letters, numbers, dots or underscores.');
 await limit(c,'username:'+id,10,3600);
 await tx(c,async t=>{
  const current=(await t.query('select username from users where id=$1 and verified for update',[id])).rows[0]?.username;
  if(!current)throw fail(401,'Sign in to continue.');
  for(const handle of [...new Set([nameOf(current),username])].sort())await reserveUsername(t,handle,id);
  if(current!==username)await t.query('update users set username=$1 where id=$2',[username,id]);
 });
 result={ok:true,username};
}
else if(a==='setNickname'){
 if(!validId(target)||target.toLowerCase()===id||typeof b.nickname!=='string')throw fail(400,'Invalid nickname or contact.');
 const nickname=b.nickname.normalize('NFC').trim();
 if(nickname.length>32||/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(nickname))throw fail(400,'Use a nickname of at most 32 characters without control characters.');
 await limit(c,'nickname:'+id,60,3600);
 await tx(c,async t=>{
  const accepted=(await t.query('select accepted from friends where a=least($1,$2) and b=greatest($1,$2) for update',[id,target])).rows[0]?.accepted;
  if(!accepted)throw fail(403,'You can only nickname accepted friends.');
  if(nickname)await t.query('insert into rc_contact_nicknames(owner_uid,peer_uid,nickname) values($1,$2,$3) on duplicate key update nickname=values(nickname)',[id,target,nickname]);
  else await t.query('delete from rc_contact_nicknames where owner_uid=$1 and peer_uid=$2',[id,target]);
 });
 result={ok:true,nickname:nickname||null};
}
else if(a==='pushKey'){result={key:vapid().publicKey}}
else if(a==='pushSubscribe'){const s=b.subscription;if(!validSubscription(s))throw fail(400,'Unsupported push subscription.');await limit(c,'push:'+id,20,3600);await q('insert into push_subscriptions(endpoint_hash,uid,subscription) values($1,$2,$3) ON DUPLICATE KEY UPDATE uid=VALUES(uid),subscription=VALUES(subscription),updated=UTC_TIMESTAMP(3)',[hash(s.endpoint),id,JSON.stringify({endpoint:s.endpoint,keys:s.keys})]);result={ok:true}}
else if(a==='pushUnsubscribe'){if(typeof b.endpoint==='string'&&b.endpoint.length<=2048)await q('delete from push_subscriptions where uid=$1 and endpoint_hash=$2',[id,hash(b.endpoint)]);result={ok:true}}
else if(a==='inbox'){
 const cursor=/^\d{1,20}$/.test(String(b.after))?String(b.after):'0',initial=cursor==='0';
 const rows=(await q('select m.id,m.sender,m.recipient,m.channel,u.username,m.body,m.created from messages m join users u on u.id=m.sender where m.id>$2 and ((m.recipient is not null and (m.sender=$1 or m.recipient=$1) and exists(select 1 from friends f where f.a=least(m.sender,m.recipient) and f.b=greatest(m.sender,m.recipient) and f.accepted)) or (m.channel is not null and exists(select 1 from channels ch join members mm on mm.server=ch.server where ch.id=m.channel and mm.uid=$1))) order by m.id '+(initial?'desc':'asc')+' limit 100',[id,cursor])).rows;
 result={messages:initial?rows.reverse():rows};
}
else if(a==='signals'){result={signals:await signals(c,id,b.cursor)}}
else if(a==='callHistory'||a==='callHistoryCount'){
 const rows=a==='callHistory'?(await q("select h.id,h.started,h.answered,h.finished,case when h.outcome is not null then h.outcome when h.answered is not null then 'answered' when h.started<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 65 SECOND) then 'missed' else 'ringing' end status,(h.callee=$1) incoming,case when h.callee=$1 then h.callee_seen else false end as seen,u.id peer,u.username from (select * from (select * from rc_call_history where caller=$1 and started>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) order by started desc,id desc limit 30) history_out union all select * from (select * from rc_call_history where callee=$1 and caller<>$1 and started>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) order by started desc,id desc limit 30) history_in) h join users u on u.id=case when h.caller=$1 then h.callee else h.caller end order by h.started desc,h.id desc limit 30",[id])).rows:[];
 const unread=(await q("select count(*) n from (select h.id from rc_call_history h where h.callee=$1 and not h.callee_seen and h.started>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) and (h.outcome='missed' or (h.answered is null and h.finished is null and h.started<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 65 SECOND))) limit 100) limited",[id])).rows[0];
 result={rows,missed:Number(unread?.n||0)};
}
else if(a==='callHistorySeen'){
 if(!Array.isArray(b.ids)||b.ids.length>30||b.ids.some(x=>!validId(x)))throw fail(400,'Invalid call history selection.');
 const ids=[...new Set(b.ids)];
 if(ids.length)await q("update rc_call_history set callee_seen=true where callee=$1 and id in ("+ids.map((_,i)=>'$'+(i+2)).join(',')+") and (outcome='missed' or (answered is null and finished is null and started<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 65 SECOND)))",[id,...ids]);
 result={ok:true};
}
else if(a==='callStatus'){
 if(!u.allowed||!validId(b.callId))throw fail(403,'Call access denied.');
 const room=(await q('select initiator,guest from rc_calls where id=$1 and expires>UTC_TIMESTAMP(3)',[b.callId])).rows[0];
 result={active:(room?.initiator===id&&room.guest===target)||(room?.guest===id&&room.initiator===target),host:room?.initiator===id&&room.guest===target};
}
else if(a==='callSignal'){
const kind=b.signal,callId=b.callId;let payload=b.payload||{};
if(!validId(target)||target===id||!validId(callId)||(!['offer','answer','ice','end','decline','busy','leave','join','hold','resume','recover','reoffer','reanswer'].includes(kind)&&!screenSignals.has(kind))||!u.allowed)throw fail(403,'Call access denied.');
if(JSON.stringify(payload).length>14000)throw fail(400,'Invalid call payload.');
if(screenSignals.has(kind))payload=screenPayload(kind,payload);
if(kind==='offer'||kind==='answer')payload=directCallDescription(kind,payload);
if(['recover','reoffer','reanswer'].includes(kind)){
 if(!validId(payload.epoch))throw fail(400,'Invalid call recovery payload.');
 if(kind!=='recover')payload=directCallDescription(kind==='reoffer'?'offer':'answer',payload);
}
if(kind==='ice'&&(typeof payload.candidate?.candidate!=='string'||payload.candidate.candidate.length>2000))throw fail(400,'Invalid ICE candidate.');
await limit(c,(screenSignals.has(kind)?'screen-signal:':'signal:')+id,240,60);
await tx(c,async t=>{
 if(kind==='offer'){
   await t.query('insert into rc_calls values($1,$2,$3,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 8 HOUR))',[callId,id,target]);
   await t.query('insert into rc_call_history(id,caller,callee) values($1,$2,$3)',[callId,id,target]);
 }else{
   const room=(await t.query('select initiator,guest from rc_calls where id=$1 and expires>UTC_TIMESTAMP(3) for update',[callId])).rows[0];
   const host=room?.initiator===id&&room.guest===target, guest=room?.guest===id&&room.initiator===target;
   if(!(host||guest)||(['end','reoffer'].includes(kind)&&!host)||(['decline','busy','answer','leave','join','recover','reanswer'].includes(kind)&&!guest))throw fail(403,'Call action not permitted.');
   if(kind==='answer')await t.query('update rc_call_history set answered=coalesce(answered,UTC_TIMESTAMP(3)) where id=$1 and finished is null',[callId]);
   if(['end','decline','busy'].includes(kind)){
    await t.query("update rc_call_history set finished=UTC_TIMESTAMP(3),outcome=case when answered is not null then 'completed' when $2='end' then 'missed' else $2 end where id=$1 and finished is null",[callId,kind]);
    await t.query('delete from rc_calls where id=$1',[callId]);
   }
 }
 await t.query('insert into call_signals(caller,recipient,call_id,kind,payload) values($1,$2,$3,$4,$5)',[id,target,callId,kind,JSON.stringify(payload)]);
});
if(kind==='offer'&&Date.now()>=nextCallHistorySweep){
 nextCallHistorySweep=Date.now()+300000;
 // Keep this new metadata to a rolling 30 days; sweep only a bounded indexed batch.
 defer(q('delete from rc_call_history where started<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) order by started limit 200'));
}
if(kind==='offer'){defer(q('delete from rc_calls where expires<UTC_TIMESTAMP(3)'));defer(q('delete from call_signals where created<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE)'));defer(sendPush(c,'where p.uid=$1',[target],{title:'Incoming '+(payload.video?'video':'voice')+' call',body:u.username+' is calling you',tag:'call-'+callId,dm:id,call:true},40))}
result={ok:true};
}
else if(a==='logout'){await q('delete from restcord.sessions where token=$1',[hash(token)]);res.setHeader('Set-Cookie',cookie('',0));result={ok:true}}
else if(a==='state'||a==='bootstrap'){
const [f,s]=await Promise.all([q(`select u.id,u.username,f.accepted,f.requester,n.nickname,case when p.presence='invisible' then 'offline' when p.presence='dnd' then 'dnd' when p.presence='away' then 'away' when rp.touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) then 'online' when rp.touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE) then 'away' else 'offline' end as presence${profileFlags('u')} from friends f join users u on u.id=case when f.a=$1 then f.b else f.a end left join rc_contact_nicknames n on f.accepted and n.owner_uid=$1 and n.peer_uid=u.id left join rc_profiles p on p.uid=u.id left join rc_presence rp on rp.uid=u.id where f.a=$1 or f.b=$1 order by coalesce(n.nickname,u.username),u.username`,[id]),q('select s.id,s.name,s.owner,null as invite,g.channel as channel_id,s.name as channel_name from rc_groups g join servers s on s.id=g.server join members m on m.server=s.id where m.uid=$1 order by s.name',[id])]);const servers=new Map();for(const row of s.rows){if(!servers.has(row.id))servers.set(row.id,{id:row.id,name:row.name,owner:row.owner,invite:row.invite,channels:[]});if(row.channel_id)servers.get(row.id).channels.push({id:row.channel_id,name:row.channel_name})}result={friends:f.rows.map(x=>({...x,accepted:Boolean(x.accepted),has_avatar:Boolean(x.has_avatar),has_banner:Boolean(x.has_banner),nickname:x.nickname||null})),servers:[...servers.values()]};if(a==='bootstrap')result.user=safeUser(u);
}else if(a==='addFriend'){
await limit(c,'friend:'+id,30,3600);
const handle=nameOf(b.username);
if(!validUsername(handle))throw fail(404,'Could not find that username.');
const other=(await q('select u.id from rc_usernames n join users u on u.id=n.uid where n.handle=$1 and u.verified',[handle])).rows[0]||(await q('select u.id from users u where u.username=$1 and u.verified and not exists(select 1 from rc_usernames n where n.handle=$1)',[handle])).rows[0];if(!other||other.id===id)throw fail(404,'Could not find that username.');
await q('insert into restcord.friends(a,b,requester) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1) ON DUPLICATE KEY UPDATE requester=requester',[id,other.id]);result={ok:true};
}else if(a==='acceptFriend'||a==='removeFriend'){
if(!validId(target))throw fail(400,'Invalid user.');
const r=a==='acceptFriend'?await q('update restcord.friends set accepted=true where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid) and requester=$2',[id,target]):await q('delete from restcord.friends where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid)',[id,target]);result={ok:r.rowCount>0};
}else if(a==='createGroup'||a==='groupAdd'){
 const create=a==='createGroup',name=String(b.name||'').trim();
 if(create&&(!name||name.length>60))throw fail(400,'Enter a group name (1–60 characters).');
 if(!create&&!validId(target))throw fail(400,'Invalid group.');
 if(!Array.isArray(b.people)||b.people.length>24||b.people.some(x=>!validId(x)))throw fail(400,'Choose up to 24 accepted friends.');
 const people=[...new Set(b.people.map(x=>x.toLowerCase()))].filter(x=>x!==id);
 if(!create&&!people.length)throw fail(400,'Choose at least one friend.');
 await limit(c,'group:'+id,20,3600);
 result=await tx(c,async t=>{
   const sid=create?uid():target;
   if(create){
     const channel=uid(),invite=randomBytes(9).toString('base64url');
     await t.query('insert into servers values($1,$2,$3,$4)',[sid,name,id,invite]);
     await t.query('insert into channels values($1,$2,$3)',[channel,sid,'group-chat']);
     await t.query('insert into rc_groups values($1,$2)',[sid,channel]);
     await t.query('insert into members values($1,$2)',[sid,id]);
   }else{
     const row=(await t.query('select s.owner from rc_groups g join servers s on s.id=g.server where s.id=$1 for update',[sid])).rows[0];
     if(row?.owner!==id)throw fail(403,'Only the group creator can add people.');
   }
   let count=Number((await t.query('select count(*) as n from members where server=$1',[sid])).rows[0].n);
   for(const person of people){
     if((await t.query('select 1 from members where server=$1 and uid=$2',[sid,person])).rowCount)continue;
     const ok=(await t.query('select 1 from friends where a=least($1,$2) and b=greatest($1,$2) and accepted',[id,person])).rowCount;
     if(!ok)throw fail(403,'You can only add accepted friends.');
     if(++count>25)throw fail(400,'A group supports up to 25 people.');
     await t.query('insert into members values($1,$2)',[sid,person]);
   }
   return {id:sid};
 });
}else if(a==='groupVoice'){
 if(!validId(target)||!await member(target))throw fail(403,'Not a group member.');
 const op=b.op,lease=b.lease;
 if(!['status','join','reconnect','poll','leave','end','signal'].includes(op)||(op!=='status'&&!validId(lease)))throw fail(400,'Invalid group call action.');
 if(op==='status'){
   const r=(await q("select v.call_id,count(p.uid) as participants from rc_group_voice v join rc_group_voice_people p on p.call_id=v.call_id and p.touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 75 SECOND) where v.gid=$1 group by v.call_id",[target])).rows[0];
   result={call:r?.call_id||null,count:Number(r?.participants||0)};
 }else{
 if(['join','reconnect','signal'].includes(op))await limit(c,'group-voice:'+(op==='signal'&&screenSignals.has(b.kind)?'screen':op)+':'+id,op==='signal'?200:40,60);
 result=await tx(c,async t=>{
   const group=(await t.query('select g.server from rc_groups g join members m on m.server=g.server and m.uid=$2 where g.server=$1 for update',[target,id])).rows[0];
   if(!group)throw fail(403,'Not a group member.');
   let v=(await t.query('select call_id,host from rc_group_voice where gid=$1',[target])).rows[0];
   const active=v?(await t.query("select uid,lease from rc_group_voice_people where call_id=$1 and touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 75 SECOND)",[v.call_id])).rows:[];
   if(v&&!active.length&&op==='join'){await t.query('delete from rc_group_voice where gid=$1',[target]);v=null}
   if(op==='join'){
     if(!v){v={call_id:uid(),host:id};await t.query('insert into rc_group_voice values($1,$2,$3)',[target,id,v.call_id]);}
     if(active.some(x=>x.uid===id&&x.lease!==lease))throw fail(409,'This account already joined from another tab.');
     if(active.length>=6&&!active.some(x=>x.uid===id))throw fail(409,'This call is full (6 people).');
     await t.query('insert into rc_group_voice_people values($1,$2,$3,UTC_TIMESTAMP(3)) on duplicate key update lease=values(lease),touched=values(touched)',[v.call_id,id,lease]);
   }else if(op==='reconnect'){
     if(!v||v.call_id!==b.call||!validId(b.previousLease)||!active.some(x=>x.uid===id&&x.lease===b.previousLease))return {closed:true};
     await t.query('update rc_group_voice_people set lease=$1,touched=UTC_TIMESTAMP(3) where call_id=$2 and uid=$3 and lease=$4',[lease,v.call_id,id,b.previousLease]);
   }else if(!v||v.call_id!==b.call||!active.some(x=>x.uid===id&&x.lease===lease)){return {closed:true}}
   if(op==='end'){
     if(v.host!==id)throw fail(403,'Only the person who started the call can end it.');
     await t.query('delete from rc_group_voice where gid=$1',[target]);return {closed:true};
   }
   if(op==='leave'){
     await t.query('delete from rc_group_voice_people where call_id=$1 and uid=$2 and lease=$3',[v.call_id,id,lease]);return {closed:true};
   }
   if(op==='signal'){
     const {to,toLease,kind}=b;let {payload}=b;
     const peer=active.find(x=>x.uid===to&&x.lease===toLease);
     if(!peer||to===id||(!['offer','answer','ice'].includes(kind)&&!screenSignals.has(kind))||JSON.stringify(payload||{}).length>14000)return {ok:false};
     if(screenSignals.has(kind))payload=screenPayload(kind,payload);
     else if(kind==='ice'&&(typeof payload?.candidate?.candidate!=='string'||payload.candidate.candidate.length>2000))throw fail(400,'Invalid call candidate.');
     else if(kind!=='ice'&&(payload?.sdp?.type!==kind||typeof payload.sdp.sdp!=='string'||!payload.sdp.sdp.startsWith('v=0')||/^m=video /m.test(payload.sdp.sdp)))throw fail(400,'Invalid audio-only call description.');
     await t.query('insert into rc_group_voice_signals(call_id,src,src_lease,dest,dest_lease,kind,payload) values($1,$2,$3,$4,$5,$6,$7)',[v.call_id,id,lease,to,toLease,kind,JSON.stringify(payload)]);return {ok:true};
   }
   if(op==='poll')await t.query('update rc_group_voice_people set touched=UTC_TIMESTAMP(3) where call_id=$1 and uid=$2 and lease=$3',[v.call_id,id,lease]);
   if(op==='join')await t.query("delete from rc_group_voice_signals where call_id=$1 and created<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 75 SECOND)",[v.call_id]);
   const cursor=/^\d{1,20}$/.test(String(b.cursor))?String(b.cursor):'0';
   const [people,sg]=await Promise.all([
     t.query("select p.uid,p.lease,u.username from rc_group_voice_people p join users u on u.id=p.uid where p.call_id=$1 and p.touched>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 75 SECOND)",[v.call_id]),
     t.query('select s.id,s.src,s.kind,s.payload from rc_group_voice_signals s join rc_group_voice_people p on p.call_id=s.call_id and p.uid=s.src and p.lease=s.src_lease where s.call_id=$1 and s.dest=$2 and s.dest_lease=$3 and s.id>$4 order by s.id asc limit 100',[v.call_id,id,lease,cursor])
   ]);return {call:v.call_id,host:v.host,people:people.rows,signals:sg.rows.map(m=>({...m,payload:JSON.parse(m.payload)}))};
 });
 }
}else if(a==='members'){
if(!await member(target))throw fail(403,'Not a member of this group.');result={members:(await q('select u.id,u.username from restcord.members m join restcord.users u on u.id=m.uid where m.server=$1 order by u.username',[target])).rows};
}else if(a==='messages'||a==='send'){
if(!validId(target)||!['dm','channel'].includes(b.kind))throw fail(400,'Invalid conversation.');
if(!u.allowed)throw fail(403,b.kind==='dm'?'You can only message accepted friends.':'Channel access denied.');
if(a==='send'){
 await limit(c,'msg:'+id,40,60);
 const body=String(b.body||'').trim(),file=b.attachment?decodeMedia(b.attachment):null;
 if(body.length>2000||(!body&&!file))throw fail(400,'Enter a message or attach a file.');
 if(file)await limit(c,'media:'+id,30,3600);
 const save=(t)=>t.query('insert into restcord.messages(sender,recipient,channel,body) values($1,$2,$3,$4)',[id,b.kind==='dm'?target:null,b.kind==='channel'?target:null,body]);
 const savedId=file?await storeMessageFile(c,save,file):(await save(c)).insertId;
 const message=(await q('select m.id,m.sender,u.username,m.recipient,m.channel,m.body,m.created,coalesce(o.mime,a.mime) AS media_mime,coalesce(o.filename,a.filename) AS media_name,o.byte_length AS media_size from messages m join users u on u.id=m.sender left join rc_media a on a.message_id=m.id left join rc_media_objects o on o.message_id=m.id where m.id=$1',[savedId])).rows[0];
 if(b.kind==='dm')defer(sendPush(c,'where p.uid=$1',[target],{title:'RestCord · '+u.username,body:'New direct message',dm:id,tag:'dm-'+id}));else defer(sendPush(c,'join members mm on mm.uid=p.uid join channels ch on ch.server=mm.server where ch.id=$1 and p.uid<>$2',[target,id],{title:'RestCord · '+u.username,body:'New group message',channel:target,tag:'channel-'+target}));result={ok:true,message}}
else{const sql=b.kind==='dm'?'(m.sender=$1 and m.recipient=$2) or (m.sender=$2 and m.recipient=$1)':'m.channel=$2 and $1::uuid is not null';const after=/^\d{1,20}$/.test(String(b.after))?String(b.after):'0';const before=/^[1-9]\d{0,19}$/.test(String(b.before))?String(b.before):null;const descending=before||after==='0';const [r,sg]=await Promise.all([q('select m.id,m.sender,u.username,m.body,m.created,coalesce(o.mime,a.mime) AS media_mime,coalesce(o.filename,a.filename) AS media_name,o.byte_length AS media_size from messages m join users u on u.id=m.sender left join rc_media a on a.message_id=m.id left join rc_media_objects o on o.message_id=m.id where ('+sql+') and m.id'+(before?'<':'>')+'$3 order by m.id '+(descending?'desc':'asc')+' limit '+(descending?'26':'100'),[id,target,before||after]),b.sync?signals(c,id,b.cursor):[]]);result={messages:descending?r.rows.slice(0,25).reverse():r.rows,hasOlder:descending?r.rows.length>25:undefined,signals:sg}}
}else throw fail(400,'Unknown action.');
}
return res.status(200).json(result);
}catch(e){if(e.code==='ER_DUP_ENTRY')return res.status(409).json({error:'That username, email or channel name is already in use.'});if(!e.status)console.error('RestCord request failed:',e.code||e.name);return res.status(e.status||500).json({error:e.status?e.message:'Something went wrong. Please try again.'})}
}
