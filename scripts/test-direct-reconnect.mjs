import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const answerSetup=html.slice(html.indexOf('async function configureVoiceSender'),html.indexOf('const micStatus='));
const code=html.slice(html.indexOf('async function rtc(c)'),html.indexOf('function queueSignals('));
function fixture(host=true){
 let now=0,seq=0;
 const timers=new Map(),sent=[],played=[],result={};
 class PC{
  connectionState='new';remoteDescription=null;
  close(){this.connectionState='closed';this.onconnectionstatechange?.()}
  async addIceCandidate(c){played.push(c)}
  async createOffer(){return {type:'offer',sdp:'v=0'}}
  async createAnswer(){return {type:'answer',sdp:'v=0'}}
  async setLocalDescription(x){this.localDescription={toJSON:()=>x}}
  async setRemoteDescription(x){this.remoteDescription=x}
 }
 const context=vm.createContext({window:{RTCPeerConnection:PC},RTCPeerConnection:PC,crypto:{randomUUID:()=>String(++seq)},
  iceConfig:async()=>({relay:false}),voicePeerConfig:()=>({}),
  setTimeout:(f,n)=>{const id=++seq;timers.set(id,[now+n,f]);return id},
  clearTimeout:id=>timers.delete(id),callPanel:()=>{},stopRing:()=>{},
  rememberVoice:()=>{},clearVoice:()=>{},releaseMic:()=>{},callStatus:()=>{},
  prepareDirectAnswer:async(c,pc,sdp)=>pc.setRemoteDescription(sdp),configureVoiceSender:async()=>{},signal:(c,kind,payload)=>{sent.push({kind,payload});return result.slow===kind?new Promise(()=>{}):Promise.resolve()}});
 vm.runInContext(code,context);
 context.call=context.newCall('peer','Peer','room',false);Object.assign(context.call,{host,answered:true});
 const tick=ms=>{const target=now+ms;while(true){const next=[...timers].sort((a,b)=>a[1][0]-b[1][0])[0];if(!next||next[1][0]>target)break;const [key,[at,fn]]=next;timers.delete(key);now=at;fn()}now=target};
 return {context,c:context.call,tick,sent,played,result};
}
test('silent initial ICE attempt makes one recovery instead of hanging',async()=>{
 const {context:x,c,tick,sent}=fixture();
 await x.rtc(c);x.watchDirectConnection(c);tick(18000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(c.recovering,true);assert.equal(sent.filter(s=>s.kind==='reoffer').length,1);
 tick(22000);assert.equal(c.recovering,false);assert.equal(c.failed,true);assert.equal(c.pc,null);
 await x.retryCallNetwork(c);assert.equal(sent.length,1);
});
test('guest exits reconnecting even if the recovery request never responds',async()=>{
 const {context:x,c,tick,result}=fixture(false);
 result.slow='recover';await x.rtc(c);
 void x.retryCallNetwork(c);assert.equal(c.recovering,true);
 tick(22000);assert.equal(c.failed,true);assert.equal(c.recovering,false);
});
test('incoming recovery is bounded before an unanswered reanswer request',async()=>{
 const {context:x,c,tick,sent,result}=fixture(false);
 result.slow='reanswer';
 void x.handleSignal({kind:'reoffer',call_id:'room',caller:'peer',payload:{epoch:'offer',sdp:{type:'offer'}}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(sent.at(-1).kind,'reanswer');
 tick(22000);assert.equal(c.failed,true);
});
test('successful reconnection clears the deadline and keeps muted state',async()=>{
 const {context:x,c,tick}=fixture();
 await x.rtc(c);await x.retryCallNetwork(c);
 assert.equal(c.recovering,true);
 c.pc.connectionState='connected';c.pc.onconnectionstatechange();
 tick(24000);assert.ok(!c.failed);assert.equal(c.recovering,false);assert.equal(c.muted,true);
});
test('remote ICE buffered before SDP survives the local offer flush',async()=>{
 const {context:x,c,played}=fixture();
 const pc=await x.rtc(c);
 c.inIce.push('early');await x.flushIce(c);
 assert.equal(c.inIce.length,1);assert.equal(played.length,0);
 pc.remoteDescription={type:'answer'};await x.flushIce(c);
 assert.deepEqual(played,['early']);
});

for(const [name,ready,paused] of [['ready',true,false],['no device',false,false],['paused',true,true]]){
 test('direct answer keeps one sendrecv audio channel with '+name,async()=>{
  const actions=[],track={kind:'audio',readyState:'live'};
  const sender={track:null,replaceTrack:async value=>{sender.track=value;actions.push('replace')}};
  const audio={direction:'recvonly',receiver:{track:{kind:'audio'}},sender};
  const pc={
   addTrack(t){actions.push('mic added');sender.track=t;return sender},
   async setRemoteDescription(){actions.push('remote offer')},
   getTransceivers:()=>[audio]
  };
  const stream=ready?{getAudioTracks:()=>[track]}:null;
  const c={stream,paused,pc};
  const fn=vm.runInNewContext(answerSetup+'\nprepareDirectAnswer');
  await fn(c,pc,{type:'offer'});
  assert.deepEqual(actions,ready&&!paused?['mic added','remote offer']:['remote offer']);
  assert.equal(audio.direction,'sendrecv');assert.equal(c.sender,sender);
  assert.equal(sender.track,ready&&!paused?track:null);
 });
}
