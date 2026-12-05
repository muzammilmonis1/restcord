import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const code=html.split('/* Call audio UI:')[1].split("paths.back=")[0].split('*/').slice(1).join('*/');
function fixture(storage={}){
 const data=new Map(Object.entries(storage)), context=vm.createContext({
  localStorage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},activeVoice:()=>true,
  updateMicUI:()=>{},releaseMic:()=>{},setInterval:()=>{}
 });
 vm.runInContext(code,context);return {ctx:context,data};
}
test('voice clock formats minutes and hours',()=>{
 const {ctx}=fixture();assert.equal(ctx.voiceElapsed(undefined,3000),'');
 assert.equal(ctx.voiceElapsed(1000,62000),'01:01');assert.equal(ctx.voiceElapsed(1000,3602000),'1:00:01');
});
test('deafen and pause only change playback, not the microphone',async()=>{
 const {ctx}=fixture({'rc:voice-controls':JSON.stringify({output:'speaker-id',volumes:{friend:.3}})});
 const c={deafened:true,muted:false};const el={sinkId:'',async setSinkId(x){this.sinkId=x}};
 await ctx.applyVoicePlayback(c,el,'friend');
 assert.equal(el.muted,true);assert.equal(c.muted,false);assert.equal(el.volume,.3);assert.equal(el.sinkId,'speaker-id');
 c.deafened=false;c.paused=true;await ctx.applyVoicePlayback(c,el,'friend');assert.equal(el.muted,true);
 c.paused=false;await ctx.applyVoicePlayback(c,el,'friend');assert.equal(el.muted,false);
});
test('switching a live muted microphone never enables the newly selected input',async()=>{
 const {ctx,data}=fixture();
 const prior={readyState:'live',enabled:false,stop(){this.stopped=true}};
 const next={readyState:'live',enabled:true,addEventListener(){}};
 const stream=t=>({getAudioTracks:()=>[t],getTracks:()=>[t]});
 const sender={track:prior,async replaceTrack(t){assert.equal(t.enabled,false);this.track=t}};
 ctx.grabMic=async id=>{assert.equal(id,'mic-2');return stream(next)};
 const c={muted:true,stream:stream(prior),sender};
 await ctx.changeVoiceInput(c,'mic-2');
 assert.equal(c.muted,true);assert.equal(c.sender.track,next);assert.equal(next.enabled,false);assert.equal(prior.stopped,true);
 assert.equal(JSON.parse(data.get('rc:voice-controls')).input,'mic-2');
});
test('selecting a device without a captured microphone stores only the preference',async()=>{
 const {ctx,data}=fixture();
 ctx.grabMic=()=>{throw Error('Unexpected permission prompt')};
 const c={muted:true,stream:null,sender:null};await ctx.changeVoiceInput(c,'mic');
 assert.equal(c.muted,true);assert.equal(JSON.parse(data.get('rc:voice-controls')).input,'mic');
});
test('speaking indicator requires measured audio level rather than connected state',async()=>{
 const {ctx}=fixture();
 const pc={getStats:async()=>new Map([[1,{kind:'audio',type:'inbound-rtp',audioLevel:.1}]])};
 assert.equal(await ctx.meterKey(pc,'inbound-rtp',.026),true);
 assert.equal(await ctx.meterKey(pc,'media-source',.026),false);
});
