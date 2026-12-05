import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const code=html.slice(html.indexOf('function voicePeerConfig('),html.indexOf('function dropGroupPeer('));
function fixture({relay=true,echo=true}={}){
 const peers=[];
 class PC{
  constructor(config){this.config=config;this.candidates=[];peers.push(this)}
  createDataChannel(){return this.lane={send:data=>{if(echo)this.other.incoming.onmessage({data})}}}
  async createOffer(){return {type:'offer'}}
  async createAnswer(){return {type:'answer'}}
  async setLocalDescription(sdp){this.localDescription=sdp;this.onicecandidate({candidate:{type:'relay'}})}
  async setRemoteDescription(sdp){
   this.remoteDescription=sdp;
   if(sdp.type==='answer'){
    this.other=peers[1];
    this.other.incoming={send:data=>this.lane.onmessage({data})};
    this.other.ondatachannel({channel:this.other.incoming});
    this.lane.onopen();
   }
  }
  async addIceCandidate(candidate){assert.ok(this.remoteDescription);this.candidates.push(candidate)}
  close(){this.closed=true}
 }
 const iceServers=[{urls:['turns:relay.test:443?transport=tcp'],username:'temporary',credential:'temporary'}];
 const x=vm.createContext({RTCPeerConnection:PC,window:{RTCPeerConnection:PC},setTimeout,clearTimeout,crypto:{randomUUID:()=> 'local-nonce'},iceConfig:async()=>({relay,iceServers})});
 vm.runInContext(code,x);
 return {x,peers,config:{relay,iceServers}};
}
test('relay check tests two relay-only peers and cleans them up',async()=>{
 const {x,peers}=fixture();
 assert.match(await x.testVoiceRelay(),/Relay connection passed/);
 assert.equal(peers.length,2);
 assert.ok(peers.every(p=>p.closed&&p.config.iceTransportPolicy==='relay'&&p.candidates.length===1));
});
test('relay check reports missing configuration without creating a peer',async()=>{
 const {x,peers}=fixture({relay:false});
 assert.match(await x.testVoiceRelay(),/not available/);assert.equal(peers.length,0);
});
test('relay check closes both peers on failure to exchange data',async()=>{
 const {x,peers,config}=fixture({echo:false});
 await assert.rejects(x.relayLoopbackTest(config,15),/timed out/);
 assert.ok(peers.every(p=>p.closed));
});
