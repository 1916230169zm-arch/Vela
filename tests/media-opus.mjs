import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {opusSize,convertOpus} from '../src/capture/native-media-controls.mjs';

// Minimal page headers only. The second test supplies a stub browser decoder.
function header(frames=2,channels=2){
  const page=new Uint8Array(47),view=new DataView(page.buffer);
  page.set(Buffer.from('OggS'));page[5]=6;page[26]=1;page[27]=19;
  page.set(Buffer.from('OpusHead'),28);page[36]=1;page[37]=channels;
  view.setUint32(6,frames,true);
  return page.buffer;
}
test('preflight rejects truncated, oversized and unsupported Ogg streams',()=>{
  assert.equal(opusSize(header(48000,1)),96000);
  assert.equal(opusSize(header(48000,2)),192000);
  assert.equal(opusSize(header(20,4)),Infinity);
  assert.equal(opusSize(header().slice(0,-1)),Infinity);
  assert.ok(opusSize(header(48000*3600))>48*1024*1024);
});
test('one decoder pass per input hash, stereo PCM interleaving and new clip digest',async()=>{
  const previous=globalThis.fetch;
  const hash=b=>createHash('sha256').update(new Uint8Array(b)).digest('hex');
  let calls=0;
  const files=new Map();
  globalThis.fetch=async path=>new Response(path==='long'?header(48000*3600):header());
  globalThis.OfflineAudioContext=class {
    async decodeAudioData(){
      calls++;
      return {length:2,numberOfChannels:2,sampleRate:48000,getChannelData:c=>c?[-1,0]:[1,.5]};
    }
  };
  try{
    const hashes=await convertOpus(['a','b','long'],(name,bytes)=>files.set(name,bytes));
    const wav=files.get('AudioAssets/opus-'+hash(header())+'.wav');
    assert.equal(calls,1);assert.equal(files.size,1);
    assert.equal(hash(wav),hashes.get(hash(header())));
    assert.equal(Buffer.from(wav).toString('ascii',0,4),'RIFF');
    assert.equal(new DataView(wav).getUint32(24,true),48000);
    assert.deepEqual(Array.from(new Int16Array(wav,44)),[32767,-32767,16384,0]);
  }finally{
    globalThis.fetch=previous;
    delete globalThis.OfflineAudioContext;
  }
});
