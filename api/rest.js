import { Pool } from 'pg';
import nodemailer from 'nodemailer';
import { randomBytes, randomInt, createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive=promisify(scrypt), hash=s=>createHash('sha256').update(s).digest('hex');
const fail=(status,message)=>Object.assign(new Error(message),{status});
let pool, init;
const schema=[
"create schema if not exists restcord",
"create table if not exists restcord.users(id uuid primary key, username text unique not null, email text unique not null, password text not null, verified boolean not null default false, code text, expires timestamptz, sent timestamptz, attempts int not null default 0, created timestamptz default now())",
"create table if not exists restcord.sessions(token text primary key, uid uuid not null references restcord.users on delete cascade, expires timestamptz not null)",
"create table if not exists restcord.friends(a uuid references restcord.users on delete cascade,b uuid references restcord.users on delete cascade, requester uuid not null, accepted boolean default false, primary key(a,b),check(a<b),check(requester=a or requester=b))",
"create table if not exists restcord.servers(id uuid primary key, name text not null, owner uuid references restcord.users on delete cascade, invite text unique not null)",
"create table if not exists restcord.members(server uuid references restcord.servers on delete cascade, uid uuid references restcord.users on delete cascade,primary key(server,uid))",
"create table if not exists restcord.channels(id uuid primary key, server uuid not null references restcord.servers on delete cascade,name text not null,unique(server,name))",
"create table if not exists restcord.messages(id bigint generated always as identity primary key, sender uuid not null references restcord.users on delete cascade, recipient uuid references restcord.users on delete cascade, channel uuid references restcord.channels on delete cascade, body text not null, created timestamptz default now(),check((recipient is null)<>(channel is null)))",
"create index if not exists messages_channel_id on restcord.messages(channel,id)",
"create index if not exists messages_dm_id on restcord.messages(sender,recipient,id)",
"create table if not exists restcord.limits(key text primary key, count int not null, until_at timestamptz not null)"
];
async function db(){if(!process.env.DATABASE_URL||!process.env.AUTH_SECRET||process.env.AUTH_SECRET.length<32)throw fail(503,'RestCord database or authentication secret is not configured yet.');if(!pool)pool=new Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:10000});if(!init)init=(async()=>{const c=await pool.connect();try{await c.query('begin');await c.query('select pg_advisory_xact_lock(92815341)');for(const s of schema)await c.query(s);await c.query('commit')}catch(e){await c.query('rollback');throw e}finally{c.release()}})().catch(e=>{init=null;throw e});await init;return pool}
const uid=()=>crypto.randomUUID(), validId=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const emailOf=s=>String(s||'').trim().toLowerCase(), nameOf=s=>String(s||'').trim().toLowerCase();
const otpHash=(email,code)=>createHmac('sha256',process.env.AUTH_SECRET).update(email+':'+code).digest('hex');
async function passwordHash(p){const salt=randomBytes(16).toString('hex');return salt+':'+(await derive(p,salt,64)).toString('hex')}
async function checkPassword(p,stored){if(typeof p!=='string'||p.length>128)return false;const [salt,h]=stored.split(':');const b=await derive(p,salt,64);return timingSafeEqual(b,Buffer.from(h,'hex'))}
async function limit(c,key,max,seconds){const r=await c.query("insert into restcord.limits values($1,1,now()+$2*interval '1 second') on conflict(key) do update set count=case when restcord.limits.until_at<now() then 1 else restcord.limits.count+1 end,until_at=case when restcord.limits.until_at<now() then excluded.until_at else restcord.limits.until_at end returning count",[key,seconds]);if(r.rows[0].count>max)throw fail(429,'Too many attempts. Try again later.')}
async function send(email,code){const {SMTP_HOST,SMTP_PORT,SMTP_USER,SMTP_PASS,SMTP_FROM}=process.env;if(!SMTP_HOST||!SMTP_USER||!SMTP_PASS||!SMTP_FROM)throw fail(503,'Email verification is not configured yet.');const port=Number(SMTP_PORT||587);const t=nodemailer.createTransport({host:SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:{user:SMTP_USER,pass:SMTP_PASS},connectionTimeout:8000,greetingTimeout:8000,socketTimeout:10000});try{await t.sendMail({from:SMTP_FROM,to:email,subject:'Your RestCord verification code',text:'Your RestCord code is '+code+'. It expires in 10 minutes. Never share this code.'})}catch{throw fail(502,'Could not deliver your verification email. Please try again.')}}
async function issue(c,u){if(u.sent&&Date.now()-new Date(u.sent).getTime()<60000)throw fail(429,'Wait 60 seconds before requesting another code.');const code=String(randomInt(100000,1000000));await c.query("update restcord.users set code=$1,expires=now()+interval '10 minutes',sent=now(),attempts=0 where id=$2",[otpHash(u.email,code),u.id]);await send(u.email,code)}
function cookie(token,age){return 'rc_session='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age}
async function session(c,res,u){const token=randomBytes(32).toString('hex');await c.query("insert into restcord.sessions values($1,$2,now()+interval '30 days')",[hash(token),u.id]);res.setHeader('Set-Cookie',cookie(token,2592000));return {id:u.id,username:u.username,email:u.email}}
const safeUser=u=>({id:u.id,username:u.username,email:u.email});
async function tx(c,fn){const conn=await c.connect();try{await conn.query('begin');const r=await fn(conn);await conn.query('commit');return r}catch(e){await conn.query('rollback');throw e}finally{conn.release()}}
export default async function handler(req,res){
res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
if(req.method!=='POST')return res.status(405).json({error:'POST required'});
if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return res.status(403).json({error:'Invalid origin'});
try{
const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{},a=b.action,c=await db(),q=(s,v)=>c.query(s,v),ip=hash(String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim());
let result;
if(['signup','login','verify','resend'].includes(a)){
const email=emailOf(b.email),p=b.password;
if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail(400,'Enter a valid email.');
await limit(c,'auth:'+ip,40,600);
await limit(c,'email:'+hash(email),15,600);
if(a==='signup'){
const username=nameOf(b.username);
if(!/^[a-z0-9_.]{3,24}$/.test(username)||typeof p!=='string'||p.length<8||p.length>128)throw fail(400,'Username: 3–24 letters, numbers, dots or underscores. Password: 8–128 characters.');
const pass=await passwordHash(p);
result=await tx(c,async t=>{const u={id:uid(),email,username};await t.query('insert into restcord.users(id,username,email,password) values($1,$2,$3,$4)',[u.id,username,email,pass]);await issue(t,u);return {verify:true,email}});
}else if(a==='login'){
const u=(await q('select * from restcord.users where email=$1',[email])).rows[0];
if(!u||!await checkPassword(p,u.password))throw fail(401,'Incorrect email or password.');
result=u.verified?{user:await session(c,res,u)}:{verify:true,email};
}else if(a==='resend'){
result=await tx(c,async t=>{const u=(await t.query('select * from restcord.users where email=$1 for update',[email])).rows[0];if(u&&!u.verified){await issue(t,u)}return {sent:true}});
}else {
if(!/^\d{6}$/.test(String(b.code)))throw fail(400,'Enter your six-digit code.');
result=await tx(c,async t=>{const u=(await t.query('select * from restcord.users where email=$1 for update',[email])).rows[0];if(!u||u.verified||!u.code||new Date(u.expires)<new Date()||u.attempts>=5)return {invalid:true};if(!timingSafeEqual(Buffer.from(u.code,'hex'),Buffer.from(otpHash(email,b.code),'hex'))){await t.query('update restcord.users set attempts=attempts+1 where id=$1',[u.id]);return {invalid:true}}await t.query('update restcord.users set verified=true,code=null,expires=null where id=$1',[u.id]);return {user:await session(t,res,u)}});
if(result.invalid)throw fail(400,'Invalid or expired code. Request a new one if needed.');
}
}else{
const token=(req.headers.cookie||'').match(/(?:^|;\s*)rc_session=([a-f0-9]{64})(?:;|$)/)?.[1];
if(!token)throw fail(401,'Sign in to continue.');
const u=(await q('select u.* from restcord.sessions s join restcord.users u on u.id=s.uid where s.token=$1 and s.expires>now() and u.verified',[hash(token)])).rows[0];
if(!u)throw fail(401,'Session expired. Sign in again.');
const id=u.id, target=b.id;
const member=async server=>validId(server)&&(await q('select 1 from restcord.members where server=$1 and uid=$2',[server,id])).rowCount>0;
const friend=async other=>validId(other)&&(await q('select 1 from restcord.friends where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid) and accepted',[id,other])).rowCount>0;
if(a==='me')result={user:safeUser(u)};
else if(a==='logout'){await q('delete from restcord.sessions where token=$1',[hash(token)]);res.setHeader('Set-Cookie',cookie('',0));result={ok:true}}
else if(a==='state'){
const [f,s]=await Promise.all([q('select u.id,u.username,f.accepted,f.requester from restcord.friends f join restcord.users u on u.id=case when f.a=$1 then f.b else f.a end where f.a=$1 or f.b=$1 order by u.username',[id]),q('select s.id,s.name,s.owner,case when s.owner=$1 then s.invite else null end as invite,coalesce((select json_agg(json_build_object(\'id\',c.id,\'name\',c.name) order by c.name) from restcord.channels c where c.server=s.id),\'[]\') as channels from restcord.servers s join restcord.members m on m.server=s.id where m.uid=$1 order by s.name',[id])]);result={friends:f.rows,servers:s.rows};
}else if(a==='addFriend'){
await limit(c,'friend:'+id,30,3600);
const other=(await q('select id from restcord.users where username=$1 and verified',[nameOf(b.username)])).rows[0];if(!other||other.id===id)throw fail(404,'Could not find that username.');
await q('insert into restcord.friends(a,b,requester) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1) on conflict do nothing',[id,other.id]);result={ok:true};
}else if(a==='acceptFriend'||a==='removeFriend'){
if(!validId(target))throw fail(400,'Invalid user.');
const r=a==='acceptFriend'?await q('update restcord.friends set accepted=true where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid) and requester=$2',[id,target]):await q('delete from restcord.friends where a=least($1::uuid,$2::uuid) and b=greatest($1::uuid,$2::uuid)',[id,target]);result={ok:r.rowCount>0};
}else if(a==='createServer'){
await limit(c,'server:'+id,10,3600);
const name=String(b.name||'').trim();if(!name||name.length>60)throw fail(400,'Enter a server name (1–60 characters).');
result=await tx(c,async t=>{const sid=uid(),invite=randomBytes(9).toString('base64url');await t.query('insert into restcord.servers values($1,$2,$3,$4)',[sid,name,id,invite]);await t.query('insert into restcord.members values($1,$2)',[sid,id]);await t.query('insert into restcord.channels values($1,$2,$3)',[uid(),sid,'general']);return {id:sid,invite}});
}else if(a==='joinServer'){
await limit(c,'join:'+id,30,3600);const r=(await q('select id from restcord.servers where invite=$1',[String(b.invite||'').trim()])).rows[0];if(!r)throw fail(404,'Invalid invite code.');await q('insert into restcord.members values($1,$2) on conflict do nothing',[r.id,id]);result={id:r.id};
}else if(a==='createChannel'){
const name=String(b.name||'').trim().toLowerCase();if(!validId(b.server)||!/^[a-z0-9-]{1,40}$/.test(name))throw fail(400,'Use lowercase letters, numbers or hyphens.');const r=await q('insert into restcord.channels(id,server,name) select $1,id,$2 from restcord.servers where id=$3 and owner=$4 returning id',[uid(),name,b.server,id]);if(!r.rowCount)throw fail(403,'Only the server owner can create channels.');result=r.rows[0];
}else if(a==='members'){
if(!await member(target))throw fail(403,'Not a member of this server.');result={members:(await q('select u.id,u.username from restcord.members m join restcord.users u on u.id=m.uid where m.server=$1 order by u.username',[target])).rows};
}else if(a==='messages'||a==='send'){
if(!validId(target)||!['dm','channel'].includes(b.kind))throw fail(400,'Invalid conversation.');
if(b.kind==='dm'){if(!await friend(target))throw fail(403,'You can only message accepted friends.')}
else{const ch=(await q('select server from restcord.channels where id=$1',[target])).rows[0];if(!ch||!await member(ch.server))throw fail(403,'Channel access denied.')}
if(a==='send'){await limit(c,'msg:'+id,40,60);const body=String(b.body||'').trim();if(!body||body.length>2000)throw fail(400,'Messages must be 1–2000 characters.');await q('insert into restcord.messages(sender,recipient,channel,body) values($1,$2,$3,$4)',[id,b.kind==='dm'?target:null,b.kind==='channel'?target:null,body]);result={ok:true}}
else{const sql=b.kind==='dm'?'(m.sender=$1 and m.recipient=$2) or (m.sender=$2 and m.recipient=$1)':'m.channel=$2 and $1::uuid is not null';const r=await q('select m.id,m.sender,u.username,m.body,m.created from restcord.messages m join restcord.users u on u.id=m.sender where '+sql+' order by m.id desc limit 100',[id,target]);result={messages:r.rows.reverse()}}
}else throw fail(400,'Unknown action.');
}
return res.status(200).json(result);
}catch(e){if(e.code==='23505')return res.status(409).json({error:'That username, email or channel name is already in use.'});if(!e.status)console.error('RestCord request failed:',e.code||e.name);return res.status(e.status||500).json({error:e.status?e.message:'Something went wrong. Please try again.'})}
}
