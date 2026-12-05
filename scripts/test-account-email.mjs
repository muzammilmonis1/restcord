import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const api=readFileSync(new URL('../api/rest.js',import.meta.url),'utf8');
const source=api.slice(api.indexOf('function restcordAccountEmail('),api.indexOf('async function issue('));
const otp='123456';
const mailbox='test-recipient@example.invalid';
function fixture(overrides={}){
 const delivered=[],connections=[];
 const env={SMTP_USER:'sender@example.invalid',SMTP_PASS:'synthetic-test-value',...overrides};
 const context=vm.createContext({
  process:{env},fail:(status,message)=>Object.assign(Error(message),{status}),
  nodemailer:{createTransport(opts){connections.push(opts);return {sendMail:async opts=>{delivered.push(opts);return{accepted:[mailbox]}}}}}
 });
 vm.runInContext(source,context);
 return {context,delivered,connections};
}
for(const [purpose,subject] of [['verification','Verify your RestCord email'],['password reset','Reset your RestCord password']]){
 test(purpose+' email has matching accessible text and HTML, with no external links',async()=>{
  const {context,delivered,connections}=fixture();
  await context.send(mailbox,otp,purpose);
  const [m]=delivered;
  assert.equal(m.subject,subject);
  assert.doesNotMatch(m.subject,/123456|urgent|!/i);
  assert.equal(m.from.name,'RestCord');assert.equal(m.from.address,'sender@example.invalid');
  assert.equal(m.to.address,mailbox);
  for(const s of [m.html,m.text]){
   assert.match(s,/123456/);assert.match(s,/10 minutes/);assert.match(s,/ignore this email/);
   assert.doesNotMatch(s,/https?:\/\/|<img|<script|tracking/i);
  }
  assert.equal(connections[0].secure,true);
  assert.equal(connections[0].disableFileAccess,true);
  assert.equal(connections[0].disableUrlAccess,true);
 });
}
test('account mail keeps an explicit sender override and requires STARTTLS on 587',async()=>{
 const {context,delivered,connections}=fixture({SMTP_FROM:'RestCord <account@example.invalid>',SMTP_PORT:'587'});
 await context.send(mailbox,otp);
 assert.equal(delivered[0].from,'RestCord <account@example.invalid>');
 assert.equal(connections[0].secure,false);assert.equal(connections[0].requireTLS,true);
});
test('non-OTP input is rejected and SMTP errors expose no credentials',async()=>{
 const {context,delivered}=fixture();
 assert.throws(()=>context.restcordAccountEmail('<svg/>'),/Invalid account email code/);
 context.nodemailer.createTransport=()=>({sendMail:async()=>{throw Error('synthetic-test-value')}});
 await assert.rejects(context.send(mailbox,otp),e=>e.status===502&&!e.message.includes('synthetic-test-value'));
 assert.equal(delivered.length,0);
});
