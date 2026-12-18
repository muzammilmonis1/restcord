import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
const html=readFileSync('index.html','utf8');
const source=html.slice(html.indexOf('async function loadMessages(force=false){'),html.indexOf('\nfunction updateInboxRow('));
const message=id=>({id});
function fixture(){
 const requested=[],painted=[];
 const el={setAttribute(){},innerHTML:''};
 const key='dmA';
 const ctx=createContext({view:{kind:'dm',id:'A'},signalCursor:'0',chatCacheKey:key,chatKey:key,chatCache:[],conversationCache:new Map(),olderByChat:new Map(),messageSyncCursor:new Map(),messageSyncPending:new Map(),document:{getElementById:()=>el},queueSignals(){},paintMessages:(messages,force)=>painted.push({ids:Array.from(messages,m=>String(m.id)),force}),renderOutbox(){},esc:String,api:async(action,args)=>{assert.equal(action,'messages');requested.push(args.after);return {messages:[],signals:[]}}});
 runInContext(source,ctx);
 return {ctx,key,requested,painted,load:(force=false)=>ctx.loadMessages(force)};
}
test('send acknowledgement must not skip an incoming message',async()=>{
 const {ctx,key,requested,painted,load}=fixture();
 ctx.messageSyncCursor.set(key,'10');
 ctx.chatCache=[message('10'),message('13')];
 ctx.api=async(_,args)=>{requested.push(args.after);return {messages:[message('11'),message('12'),message('13')],signals:[]}};
 await load();
 assert.deepEqual(requested,['10']);
 assert.deepEqual(painted[0].ids,['10','11','12','13']);
 assert.equal(ctx.messageSyncCursor.get(key),'13');
});
test('initial history still loads after a fast send and exposes older messages',async()=>{
 const {ctx,key,painted,load}=fixture();
 ctx.chatCache=[message('30')];
 ctx.api=async(_,args)=>{assert.equal(args.after,'0');return {messages:[message('29'),message('30')],hasOlder:true,signals:[]}};
 await load();
 assert.deepEqual(painted[0].ids,['29','30']);
 assert.equal(painted[0].force,true);
 assert.equal(ctx.olderByChat.get(key),true);
});
test('only one request per conversation can be pending',async()=>{
 const {ctx,key,load}=fixture();
 let finish,calls=0;
 ctx.api=()=>{calls++;return new Promise(r=>{finish=r})};
 const pending=load();await load();assert.equal(calls,1);
 finish({messages:[message('5')],signals:[]});await pending;
 assert.equal(ctx.messageSyncPending.size,0);
 assert.equal(ctx.messageSyncCursor.get(key),'5');
});
test('failed read preserves cursor and can retry',async()=>{
 const {ctx,key,load}=fixture();
 ctx.messageSyncCursor.set(key,'8');
 ctx.api=async()=>{throw Error('offline')};
 await load();assert.equal(ctx.messageSyncCursor.get(key),'8');assert.equal(ctx.messageSyncPending.size,0);
 ctx.api=async(_,args)=>{assert.equal(args.after,'8');return {messages:[message('9')],signals:[]}};
 await load();assert.equal(ctx.messageSyncCursor.get(key),'9');
});
test('old account response cannot update a new session',async()=>{
 const {ctx,key,painted,load}=fixture();
 let finish;
 ctx.api=()=>new Promise(r=>{finish=r});
 const pending=load();ctx.messageSyncPending.clear();ctx.messageSyncCursor.clear();
 finish({messages:[message('99')],signals:[]});await pending;
 assert.equal(ctx.messageSyncCursor.has(key),false);assert.equal(painted.length,0);
});
test('numeric and string IDs deduplicate; empty pages preserve cursor',async()=>{
 const {ctx,key,painted,load}=fixture();
 ctx.messageSyncCursor.set(key,'2');ctx.chatCache=[message(3)];
 ctx.api=async()=>({messages:[message('3')],signals:[]});await load();
 assert.deepEqual(painted[0].ids,['3']);
 ctx.api=async()=>({messages:[],signals:[]});await load();
 assert.equal(ctx.messageSyncCursor.get(key),'3');
});

test('recent previews survive navigation without replacing full history',()=>{
 const ctx=createContext({conversationCache:new Map()});
 const start=html.indexOf('const inboxLatest=new Map()');
 runInContext(html.slice(start,html.indexOf('function orbitRow(',start)),ctx);
 runInContext("inboxLatest.set('dmB',{id:'9007199254740993',body:'latest'})",ctx);
 ctx.conversationCache.set('dmA',[message('9007199254740992')]);
 assert.equal(ctx.recentFirst([{id:'A'},{id:'B'}])[0].id,'B');
 assert.equal(ctx.conversationCache.has('dmB'),false);
 ctx.conversationCache.set('dmB',[message('2')]);
 assert.equal(ctx.recentMessage('dmB').body,'latest');
 ctx.conversationCache.set('dmB',[message('9007199254740994')]);
 assert.equal(ctx.recentMessage('dmB').id,'9007199254740994');
});

test('mixed ID types keep the current DM read and identify outgoing previews',()=>{
 const start=html.indexOf('function updateInboxRow(');
 const small={},time={},unreadByChat=new Map();
 const row={dataset:{id:'2'},classList:{toggle(){}},querySelector:s=>s==='time'?time:small,closest:()=>null};
 const ctx=createContext({view:{kind:'dm',id:'2'},user:{id:'1'},unreadByChat,inboxLatest:new Map(),recentMessage:()=>null,paintTitleInbox(){},document:{querySelectorAll:()=>[row]}});
 runInContext(html.slice(start,html.indexOf('async function loadInbox',start)),ctx);
 ctx.updateInboxRow({sender:2,recipient:1,id:1,body:'hi',created:0});
 assert.equal(unreadByChat.size,0);
 assert.equal(small.textContent,'hi');
 ctx.view.kind='friends';
 ctx.updateInboxRow({sender:1,recipient:2,id:2,body:'hello',created:1});
 assert.equal(small.textContent,'You: hello');
 assert.equal(unreadByChat.size,0);
 ctx.updateInboxRow({sender:2,recipient:1,id:3,body:'thanks',created:2});
 assert.equal(unreadByChat.get('dm2'),true);
});
