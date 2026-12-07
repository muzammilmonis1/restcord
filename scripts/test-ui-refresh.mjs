import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import vm from 'node:vm';

// Exercise the real rendering and event handlers without a database or browser dependencies.
// Layout/contrast and native focus behavior still require the browser checklist in DESIGN.md.
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const authSource=html.slice(html.indexOf('function authStory('),html.indexOf('const skeletonRows='));
const homeSource=html.slice(html.indexOf('function renderWaHome('),html.indexOf('function renderFriends('));
const escapeSource=html.slice(html.indexOf('const esc='),html.indexOf('const avatarIds='));

class Element {
 constructor(){this.children=[];this.attributes={};this.listeners={};this.innerHTML='';this.textContent='';this.hidden=false;this.disabled=false}
 setAttribute(key,value){this.attributes[key]=value}
 addEventListener(name,callback){this.listeners[name]=callback}
 append(child){this.children.push(child)}
 before(wrapper){this.wrapper=wrapper}
 insertAdjacentHTML(_position,value){this.innerHTML+=value}
}
function fixture(){
 const elements=new Map(['authform','recoveryform','form-error','content'].map(id=>[id,new Element()]));
 const main=new Element(),root=new Element(),title=new Element(),topbar=new Element();
 const inputs=[];
 main.querySelectorAll=()=>inputs;
 root.querySelector=()=>main;
 const button=new Element();button.textContent='Log In';
 for(const id of ['authform','recoveryform'])elements.get(id).querySelector=selector=>{
  assert.equal(selector,'[type="submit"]','password toggle must not be mistaken for submit');return button;
 };
 const calls=[],errors=[];
 const context=vm.createContext({
  root,authMode:'login',email:'',pending:false,user:{id:'self',username:'sam'},state:{friends:[]},
  document:{getElementById:id=>elements.get(id),createElement:()=>new Element(),querySelector:s=>s==='.topbar .title'?title:topbar},
  icon:()=>'<svg aria-hidden="true"></svg>',av:()=>'<div class="avatar"></div>',contactName:p=>p.nickname||p.username,
  api:async(action,data)=>{calls.push({action,data});return {}},enter:async()=>{},showError:e=>errors.push(e),notify:()=>{},
  FormData:class {constructor(form){this.data=form.data||{}}get(key){return this.data[key]??null}}
 });
 vm.runInContext(escapeSource+authSource+homeSource,context);
 const submit=id=>elements.get(id).listeners.submit({preventDefault(){},currentTarget:elements.get(id)});
 return {context,root,main,inputs,elements,button,calls,errors,submit,title,topbar};
}

test('auth screens keep required fields, recovery links, and an accessible illustration',()=>{
 const f=fixture();
 f.context.auth('login');
 assert.match(f.root.innerHTML,/autocomplete="current-password"/);
 assert.match(f.root.innerHTML,/data-act="forgot"/);
 assert.match(f.root.innerHTML,/role="img" aria-label="Illustration/);
 f.context.auth('signup');
 assert.match(f.root.innerHTML,/id="username"[^>]+required/);
 assert.match(f.root.innerHTML,/autocomplete="new-password"[^>]+minlength="8"/);
 f.context.email='<test@example.invalid>';
 f.context.auth('verify');
 assert.match(f.root.innerHTML,/&lt;test@example.invalid&gt;/);
 assert.match(f.root.innerHTML,/autocomplete="one-time-code"/);
 assert.match(f.root.innerHTML,/data-act="resend"/);
});

test('password visibility controls are non-submit buttons with explicit state and target',()=>{
 const f=fixture(),input=new Element();input.name='password';input.type='password';input.id='password';input.value='unchanged';f.inputs.push(input);
 f.context.enhanceAuth();
 const toggle=input.wrapper.children[1];
 assert.equal(toggle.type,'button');assert.equal(toggle.attributes['aria-controls'],'password');
 assert.equal(toggle.attributes['aria-pressed'],'false');
 toggle.listeners.click();
 assert.equal(input.type,'text');assert.equal(toggle.attributes['aria-pressed'],'true');assert.equal(toggle.textContent,'Hide');
 toggle.listeners.click();
 assert.equal(input.type,'password');assert.equal(input.value,'unchanged');assert.equal(toggle.textContent,'Show');
});

test('login loading state disables the submit button, blocks double submission, and recovers on error',async()=>{
 const f=fixture();let reject;
 f.context.api=()=>new Promise((_,r)=>{reject=r});
 f.context.auth('login');
 f.elements.get('authform').data={email:'sam@example.invalid',password:'synthetic-password'};
 const first=f.submit('authform');
 assert.equal(f.button.disabled,true);assert.equal(f.button.textContent,'Signing in…');
 assert.equal(f.context.pending,true);
 const originalReject=reject;await f.submit('authform');assert.equal(reject,originalReject);
 reject(new Error('Unable to sign in'));await first;
 assert.equal(f.context.pending,false);assert.equal(f.button.disabled,false);assert.equal(f.button.textContent,'Log In');
 assert.deepEqual(f.errors,['Unable to sign in']);
});

test('signup still sends the original API payload and transitions to verification',async()=>{
 const f=fixture();f.context.api=async(action,data)=>{f.calls.push({action,data});return {verify:true,email:data.email}};
 f.context.auth('signup');
 f.elements.get('authform').data={email:'sam@example.invalid',username:'sam',password:'synthetic-password'};
 await f.submit('authform');
 assert.equal(f.calls[0].action,'signup');assert.equal(f.calls[0].data.username,'sam');
 assert.equal(f.calls[0].data.password,'synthetic-password');assert.match(f.root.innerHTML,/Check your email/);
});

test('reset inputs have associated labels and password mismatch never calls the API',async()=>{
 const f=fixture();f.context.recovery('reset');
 for(const id of ['recovery-email','recovery-code','recovery-password','recovery-confirm']){
  assert.ok(f.root.innerHTML.includes('for="'+id+'"'));assert.ok(f.root.innerHTML.includes('id="'+id+'"'));
 }
 f.elements.get('recoveryform').data={password:'first-password',confirm:'different-password'};
 await f.submit('recoveryform');assert.equal(f.calls.length,0);assert.deepEqual(f.errors,['Passwords do not match.']);
});

test('home uses real accepted friends only and escapes names and identifiers',()=>{
 const f=fixture();f.context.user.username='<img src=x onerror=alert(1)>';
 f.context.state.friends=[{id:'friend"bad',username:'friend',nickname:'<script>bad</script>',accepted:true},{id:'pending',username:'Not yet friends',accepted:false}];
 f.context.renderWaHome();const markup=f.elements.get('content').innerHTML;
 assert.match(markup,/1 friend to catch up with/);
 assert.match(markup,/&lt;img src=x onerror=alert\(1\)&gt;/);
 assert.match(markup,/&lt;script&gt;bad&lt;\/script&gt;/);
 assert.match(markup,/data-id="friend&quot;bad"/);
 assert.doesNotMatch(markup,/Not yet friends|<script>|<img/);
 for(const act of ['addTab','groupDialog','home','dm'])assert.ok(markup.includes('data-act="'+act+'"'));
 assert.match(f.title.innerHTML,/Your space/);
});

test('empty home offers existing actions without fictional people or activity',()=>{
 const f=fixture();f.context.renderWaHome();const markup=f.elements.get('content').innerHTML;
 assert.match(markup,/Your connections start here/);
 assert.doesNotMatch(markup,/home-contacts|data-act="dm"|online/i);
});

test('dialogs contain keyboard focus, ignore hidden/disabled controls, and restore the opener',()=>{
 const source=html.slice(html.indexOf('let discordJumpTrigger=null'),html.indexOf('function openJump('));
 let focused=null;
 const control=(options={})=>({tabIndex:0,isConnected:true,getClientRects:()=>[{}],focus(){focused=this},...options});
 const first=control(),middle=control(),last=control(),opener=control();
 const controls=[control({disabled:true}),first,middle,last,control({getClientRects:()=>[]}),control({tabIndex:-1})];
 const modal={hidden:false,querySelectorAll:()=>controls,contains:el=>controls.includes(el),addEventListener(){},classList:{contains:()=>false}};
 const document={activeElement:last};
 const context=vm.createContext({modal,document,opener});vm.runInContext(source,context);
 const event=(options={})=>({key:'Tab',preventDefault(){this.defaultPrevented=true},...options});
 const forward=event();context.containDialogFocus(forward);assert.equal(focused,first);assert.equal(forward.defaultPrevented,true);
 document.activeElement=first;context.containDialogFocus(event({shiftKey:true}));assert.equal(focused,last);
 document.activeElement=middle;focused=null;context.containDialogFocus(event());assert.equal(focused,null);
 document.activeElement=last;context.containDialogFocus(event({defaultPrevented:true}));assert.equal(focused,null);
 modal.hidden=true;context.containDialogFocus(event());assert.equal(focused,null);
 modal.hidden=false;vm.runInContext('modalOpener=opener',context);context.closeModal();
 assert.equal(modal.hidden,true);assert.equal(focused,opener);
});

test('refresh assets ship in the Vercel build and service worker offline shell',async()=>{
 assert.match(html,/<link rel="stylesheet" href="\/restcord.css">/);
 assert.ok(existsSync(new URL('../restcord.css',import.meta.url)));
 const build=readFileSync(new URL('./build.mjs',import.meta.url),'utf8');assert.match(build,/'restcord.css'/);
 const handlers={},cached=[],responses=[];
 const context=vm.createContext({
  URL,URLSearchParams,
  self:{location:{origin:'https://example.invalid'},addEventListener:(name,fn)=>{handlers[name]=fn},skipWaiting:async()=>{}},
  caches:{open:async()=>({addAll:async files=>cached.push(...files)}),match:async request=>({offline:request.url})},
  fetch:async()=>{throw Error('offline')}
 });
 vm.runInContext(readFileSync(new URL('../sw.js',import.meta.url),'utf8'),context);
 let installed;handlers.install({waitUntil:p=>{installed=p}});await installed;
 assert.ok(cached.includes('/restcord.css'));
 const request={method:'GET',url:'https://example.invalid/restcord.css'};
 handlers.fetch({request,respondWith:p=>responses.push(p)});
 assert.equal((await responses[0]).offline,request.url);
 handlers.fetch({request:{method:'GET',url:'https://example.invalid/api/rest'},respondWith:()=>assert.fail('API must not be cached')});
});
