'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {create,resolveBarcode}=require('../employee-fast-scanner.js');
const sandbox={};vm.runInNewContext(fs.readFileSync('batco-scan-pro.js','utf8'),sandbox);const pro=sandbox.BatcoScanPro;
const items=[{id:'AR_289'},{id:'BA_289'},{id:'BA_052'}];
const prefix='546983500289';let sum=0;for(let i=prefix.length-1,j=0;i>=0;i--,j++)sum+=Number(prefix[i])*(j%2?1:3);
const ean=prefix+((10-sum%10)%10);
assert.equal(resolveBarcode(ean,items,pro).query,'AR_289');assert.equal(resolveBarcode('BA_289',items,pro).query,'BA_289');
assert.equal(resolveBarcode(ean.slice(0,-1)+((Number(ean.at(-1))+1)%10),items,pro).reason,'checksum');
assert.equal(resolveBarcode('UNKNOWN',items,pro).reason,'missing');
assert.equal(resolveBarcode('BA_289',[...items,{id:'BA_289'}],pro).reason,'ambiguous');
function fixture({native=true,delay=false,values=['BA_052']}={}){
 let tracksStopped=0,cameraCalls=0,zxingCalls=0,controlStops=0,reads=[],errors=[],clock=0;
 let release;const pending=new Promise(r=>release=r);
 const track={stop(){tracksStopped++},getCapabilities:()=>({focusMode:['continuous']}),applyConstraints:async()=>{}};
 const stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const video={readyState:4,videoWidth:1920,videoHeight:1080,srcObject:null,play:async()=>{},pause(){}};
 const env={navigator:{mediaDevices:{getUserMedia:async()=>{cameraCalls++;if(delay)await pending;return stream}}},setTimeout(fn){clock+=2300;return setTimeout(fn,0)},clearTimeout,document:{createElement:()=>({getContext:()=>({translate(){},rotate(){},drawImage(){}})})}};
 if(native)env.BarcodeDetector=class{static async getSupportedFormats(){return ['code_128']}async detect(){return values.splice(0,1).map(rawValue=>({rawValue}))}};
 const lib={DecodeHintType:{TRY_HARDER:1,POSSIBLE_FORMATS:2},BarcodeFormat:{CODE_128:1},BrowserMultiFormatReader:class{constructor(h,o){assert.equal(o.delayBetweenScanAttempts,90)}async decodeFromStream(s,v,cb){assert.equal(s,stream);zxingCalls++;cb({getText:()=> 'BA_052'});return {stop(){controlStops++}}}}};
 const scanner=create({video,env,now:()=>clock,loadZxing:async()=>lib,onRead(raw){reads.push(raw);return resolveBarcode(raw,items,pro).matched},onError:e=>errors.push(e)});
 return {scanner,release,stats:()=>({tracksStopped,cameraCalls,zxingCalls,controlStops,reads,errors})};
}
(async()=>{
 const a=fixture();await a.scanner.start();await new Promise(r=>setTimeout(r,10));assert.deepEqual(a.stats().reads,['BA_052']);assert.equal(a.stats().cameraCalls,1);assert.equal(a.stats().tracksStopped,1);assert.equal(a.stats().zxingCalls,0);
 const b=fixture({native:false});await b.scanner.start();assert.equal(b.stats().zxingCalls,1);assert.equal(b.stats().tracksStopped,1);assert.equal(b.stats().controlStops,1);
 const c=fixture({values:['UNKNOWN']});await c.scanner.start();await new Promise(r=>setTimeout(r,20));assert.deepEqual(c.stats().reads,['UNKNOWN','BA_052']);assert.equal(c.stats().cameraCalls,1);assert.equal(c.stats().zxingCalls,1);
 const d=fixture({delay:true});const p=d.scanner.start();d.scanner.stop();d.release();await p;assert.equal(d.stats().tracksStopped,1);assert.equal(d.stats().reads.length,0);
 const src=fs.readFileSync('runtime/index-v37-source.txt','utf8'),modal=src.slice(src.indexOf('const BarcodeScannerModal = memo'),src.indexOf('// V56.25 مدير ربط صور المنتجات'));
 assert(modal.includes('BatcoEmployeeFastScanner'));assert(!modal.includes('createVerifier'));assert(!modal.includes('Html5Qrcode'));assert(modal.includes('onScanRef.current(result.query)'));assert(src.includes('setShowScanner(false); setQuery(scannedText)'));
 console.log('PASS: first valid frame, exact SKU/checksum, unknown/ambiguous rejection, Safari fallback, one camera, late close, search integration');
})().catch(e=>{console.error(e);process.exitCode=1});
