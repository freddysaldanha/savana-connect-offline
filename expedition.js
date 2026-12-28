(() => {
'use strict';
const API='https://expedicao-ushuaia-savana-2027.cozydust.chatgpt.site/api/';
const get=id=>document.getElementById(id), dataToggle=get('exp-data'), cameraToggle=get('exp-camera'), status=get('exp-status'), gpsStatus=get('exp-gps'),camStatus=get('exp-camstatus'),camIndicator=get('cam-indicator');
const store={get(k){try{return localStorage.getItem(k)}catch{return null}},set(k,v){try{localStorage.setItem(k,v)}catch{}},del(k){try{localStorage.removeItem(k)}catch{}}};
let key=store.get('expedition-key')||'', dataOn=!!key&&store.get('expedition-data')!=='off', cameraOn=!!key&&store.get('expedition-camera')!=='off';
let gps,watch=null,gpsGeneration=0,gpsStartedAt=0,sensors={},media,preview,mediaPromise,mediaEpoch=0,peers=new Map(),videoBusy=false,frameBusy=false,lastView=0,lastPos=null,dirty=false,needsRetry=false,publishPromise=null,bluetti={value:null,at:0};
try{lastPos=JSON.parse(store.get('expedition-position')||'null')}catch{}
window.SavanaExpedition={get dataEnabled(){return dataOn},sensors(coolant,ambient,load,fuel,ambientAt,fuelAt,boxPipe,boxPan,boxAt){const now=Date.now();sensors={coolant:Number.isFinite(coolant)?coolant:null,ambient:Number.isFinite(ambient)?ambient:null,ambientAt:ambientAt??now,fuel:Number.isFinite(fuel)&&fuel>=0&&fuel<=100?fuel:null,fuelAt:fuelAt??now,boxPipe:Number.isFinite(boxPipe)?boxPipe:null,boxPan:Number.isFinite(boxPan)?boxPan:null,boxAt:boxAt??now,load:Number.isFinite(load)&&load>=0&&load<=100?load:null,at:now}}};
function ui(){dataToggle.checked=dataOn;cameraToggle.checked=cameraOn;dataToggle.disabled=!key;cameraToggle.disabled=!key;get('exp-unpair').hidden=!key;get('exp-key').hidden=!!key;get('exp-pair').hidden=!!key}
function note(x){status.textContent=x}
function request(path,body,kind='application/json'){const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),6500);return fetch(API+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+key,...(body===undefined?{}:{'Content-Type':kind})},body:body===undefined?undefined:kind==='application/json'?JSON.stringify(body):body,cache:'no-store',signal:ctrl.signal}).finally(()=>clearTimeout(t))}
function gpsStart(){if(!dataOn||watch!==null)return;if(!navigator.geolocation){gpsStatus.textContent='GPS indisponível';return}const generation=++gpsGeneration;gpsStartedAt=Date.now();try{watch=navigator.geolocation.watchPosition(p=>{
 if(!dataOn||generation!==gpsGeneration)return;const c=p.coords;if(!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude)||!Number.isFinite(p.timestamp))return;
 if(lastPos&&p.timestamp<lastPos.positionAt)return;
 if(Number.isFinite(c.accuracy)&&c.accuracy>2000){gpsStatus.textContent='GPS: precisão baixa, mantendo a última posição';return;}
 gps={lat:c.latitude,lon:c.longitude,accuracy:c.accuracy,altitude:Number.isFinite(c.altitude)?c.altitude:null,speed:Number.isFinite(c.speed)&&c.speed>=0?c.speed*3.6:null,heading:Number.isFinite(c.heading)?c.heading:null,positionAt:p.timestamp};
 lastPos=gps;store.set('expedition-position',JSON.stringify(lastPos));gpsStatus.textContent='GPS: precisão '+Math.round(c.accuracy)+' m';
},e=>{if(!dataOn||generation!==gpsGeneration)return;gpsStatus.textContent='GPS: '+(e.code===1?'autorize a localização':'sem posição, mantendo a última');gps=null;if(e.code===1)gpsStartedAt=Date.now()},{enableHighAccuracy:true,maximumAge:3000,timeout:20000})}catch{gpsStatus.textContent='GPS: indisponível'}}
function gpsStop(){gpsGeneration++;if(watch!==null){try{navigator.geolocation?.clearWatch(watch)}catch{}}watch=null;gps=null;gpsStartedAt=0;gpsStatus.textContent='GPS: compartilhamento desligado'}
// Bluefy/iOS may keep a watch ID after switching away without delivering new positions.
// Re-arm only stale GPS watches; do not change any BLE or camera work.
function gpsRecover(){
 if(!dataOn||document.hidden)return;
 const now=Date.now();
 if(watch===null){if(now-gpsStartedAt>=30000)gpsStart();return}
 if(now-gpsStartedAt<35000||now-(lastPos?.positionAt||0)<30000)return;
 gpsGeneration++;
 try{navigator.geolocation?.clearWatch(watch)}catch{}
 watch=null;gps=null;gpsStatus.textContent='GPS: recuperando sinal…';gpsStart();
}
function parse(s){const n=parseFloat(String(s||'').trim().replace(',','.'));return Number.isFinite(n)?n:null}
const battery=document.querySelector('[data-device="ac70p"] [data-reading="percent"]');
function readBattery(){const v=parse(battery?.textContent);bluetti={value:v!=null&&v>=0&&v<=100?v:null,at:Date.now()}}
if(battery){readBattery();new MutationObserver(readBattery).observe(battery,{childList:true,characterData:true,subtree:true})}
function packet(){const now=Date.now(),recent=now-(sensors.at||0)<20000,bRecent=now-bluetti.at<25000,position=gps||lastPos||{};return {dataEnabled:dataOn,camera:cameraOn,...(dataOn?{...position,coolant:recent?sensors.coolant:null,ambient:recent&&now-sensors.ambientAt<90000?sensors.ambient:null,fuel:recent&&now-sensors.fuelAt<90000?sensors.fuel:null,boxPipe:recent&&now-sensors.boxAt<20000?sensors.boxPipe:null,boxPan:recent&&now-sensors.boxAt<20000?sensors.boxPan:null,load:recent?sensors.load:null,bluetti:bRecent?bluetti.value:null,sensorAt:{coolant:sensors.at,ambient:sensors.ambientAt,fuel:sensors.fuelAt,boxPipe:sensors.boxAt,boxPan:sensors.boxAt,load:sensors.at,bluetti:bluetti.at}}:{})}}
// Serial queue: a switch changed during an upload is always transmitted next.
function publish(){if(!key)return Promise.resolve(false);dirty=true;if(publishPromise)return publishPromise;publishPromise=(async()=>{let ok=false;while(dirty&&key){dirty=false;try{const r=await request('publish',packet());if(r.status===401){note('Código inválido. Desvincule e confira o código.');needsRetry=false;return false}if(!r.ok)throw Error();ok=true;needsRetry=false;note(dataOn||cameraOn?'Expedição online · '+new Date().toLocaleTimeString('pt-BR'):'Compartilhamento desligado')}catch{needsRetry=true;note('Sem internet · nova tentativa automática');return false}}return ok})().finally(()=>{publishPromise=null});return publishPromise}
// Indicator only: reuse the existing viewer query and successful frame response.
let viewerCount=0,lastFrameSentAt=0;
function updateCamIndicator(){
 try {
 if(!camIndicator)return;
 const track=media?.getVideoTracks().some(t=>t.readyState==='live');
 const peer=[...peers.values()].some(p=>p.connectionState==='connected'||(!p.connectionState&&['connected','completed'].includes(p.iceConnectionState)));
 const live=Boolean(key&&cameraOn&&navigator.onLine!==false&&viewerCount>0&&track&&Date.now()-lastView<=40000&&(peer||(lastFrameSentAt>0&&Date.now()-lastFrameSentAt<8000)));
 const state=live?'live':'idle';
 if(camIndicator.dataset.state===state)return;
 camIndicator.dataset.state=state;
 const label=live?'Câmera transmitindo para espectadores':'Sem transmissão confirmada';
 camIndicator.title=label;camIndicator.setAttribute('aria-label','CAM: '+label);
 } catch {} // Never interrupt camera or telemetry for the indicator.
}
function stopStream(){viewerCount=0;lastFrameSentAt=0;mediaEpoch++;for(const p of peers.values())p.close();peers.clear();if(media)media.getTracks().forEach(t=>t.stop());media=null;if(preview){preview.srcObject=null;preview.remove();preview=null}camStatus.textContent=cameraOn?'Câmera: aguardando espectador':'Câmera: desligada';updateCamIndicator()}
async function openMedia(){if(media?.getVideoTracks().some(t=>t.readyState==='live'))return media;if(mediaPromise)return mediaPromise;if(!navigator.mediaDevices?.getUserMedia)throw Error('Câmera não disponível no navegador');const epoch=mediaEpoch;mediaPromise=(async()=>{
 let stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:640},height:{ideal:360},frameRate:{ideal:15,max:20}}});
 if(!cameraOn||epoch!==mediaEpoch||stream.getVideoTracks()[0]?.getSettings?.().facingMode==='user'){stream.getTracks().forEach(t=>t.stop());throw Error('Câmera traseira indisponível ou compartilhamento desligado')}
 media=stream;preview=document.createElement('video');preview.muted=true;preview.autoplay=true;preview.playsInline=true;preview.setAttribute('webkit-playsinline','');preview.setAttribute('aria-hidden','true');preview.style.cssText='position:fixed;left:0;top:0;width:1px;height:1px;opacity:.01;pointer-events:none';document.body.appendChild(preview);preview.srcObject=stream;await preview.play().catch(()=>{});return stream
})().finally(()=>{mediaPromise=null});return mediaPromise}
const waitIce=p=>new Promise(resolve=>{if(p.iceGatheringState==='complete')return resolve();const f=()=>{if(p.iceGatheringState==='complete'){p.removeEventListener('icegatheringstatechange',f);clearTimeout(t);resolve()}};const t=setTimeout(()=>{p.removeEventListener('icegatheringstatechange',f);resolve()},4500);p.addEventListener('icegatheringstatechange',f)});
async function viewers(){if(!key||!cameraOn||videoBusy)return;videoBusy=true;try{const r=await request('viewers');if(!r.ok)throw Error();const {viewers:v}=await r.json();if(!cameraOn)return;viewerCount=v.length; if(!viewerCount)lastFrameSentAt=0; const ids=new Set(v.map(x=>x.id));for(const [id,p] of peers)if(!ids.has(id)||p.connectionState==='failed'||p.connectionState==='closed'){p.close();peers.delete(id)}if(!v.length){if(media)stopStream();return}lastView=Date.now();const stream=await openMedia();if(!cameraOn)return;camStatus.textContent='Câmera: transmitindo para '+v.length+' espectador(es)';
for(const x of v.slice(0,4)){if(!cameraOn)return;if(peers.has(x.id)||x.sdp==='fallback'||!window.RTCPeerConnection)continue;try{const p=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});peers.set(x.id,p);await p.setRemoteDescription({type:'offer',sdp:x.sdp});for(const t of stream.getVideoTracks())p.addTrack(t,stream);await p.setLocalDescription(await p.createAnswer());await waitIce(p);if(!cameraOn||peers.get(x.id)!==p)return;const a=await request('answer',{id:x.id,type:'answer',sdp:p.localDescription.sdp});if(!a.ok)throw Error()}catch{peers.get(x.id)?.close();peers.delete(x.id)}}}catch(e){if(media&&Date.now()-lastView>40000)stopStream();if(cameraOn&&['NotAllowedError','NotFoundError'].includes(e.name)){cameraOn=false;store.set('expedition-camera','off');ui();stopStream();camStatus.textContent='Câmera: autorize novamente pelo interruptor';publish()}else if(cameraOn)camStatus.textContent='Câmera: aguardando conexão'}finally{videoBusy=false;updateCamIndicator()}}
const canvas=document.createElement('canvas');canvas.width=480;canvas.height=270;
async function frame(){if(!cameraOn||!preview||preview.readyState<2||!preview.videoWidth||!preview.videoHeight||Date.now()-lastView>40000||frameBusy)return;frameBusy=true;try{const ctx=canvas.getContext('2d');const ratio=preview.videoWidth/preview.videoHeight;const w=Math.min(480,270*ratio),h=w/ratio;ctx.fillStyle='#000';ctx.fillRect(0,0,480,270);ctx.drawImage(preview,(480-w)/2,(270-h)/2,w,h);const blob=await new Promise(res=>canvas.toBlob(res,'image/jpeg',.58));if(blob&&cameraOn){const r=await request('frame',blob,'image/jpeg');if(r.ok&&cameraOn&&viewerCount)lastFrameSentAt=Date.now()}}catch{}finally{frameBusy=false;updateCamIndicator()}}
async function authorizeCamera(){try{await openMedia();if(!cameraOn)return;if(!lastView||Date.now()-lastView>40000)stopStream();camStatus.textContent='Câmera autorizada · aguardando espectador'}catch(e){if(cameraOn){cameraOn=false;store.set('expedition-camera','off');ui();camStatus.textContent='Câmera não autorizada: '+e.message}}}
dataToggle.onchange=()=>{dataOn=dataToggle.checked;store.set('expedition-data',dataOn?'on':'off');if(dataOn)gpsStart();else gpsStop();publish()};
cameraToggle.onchange=()=>{cameraOn=cameraToggle.checked;store.set('expedition-camera',cameraOn?'on':'off');if(cameraOn)authorizeCamera().finally(publish);else{stopStream();publish()}};
get('exp-pair').onclick=async()=>{const val=get('exp-key').value.trim();if(!val){note('Informe o código da expedição.');return}get('exp-pair').disabled=true;key=val;try{const r=await request('viewers');if(!r.ok)throw Error();store.set('expedition-key',key);get('exp-key').value='';dataOn=true;cameraOn=true;store.set('expedition-data','on');store.set('expedition-camera','on');ui();gpsStart();publish();await authorizeCamera();publish()}catch{key='';note('Código incorreto ou servidor indisponível.');ui()}finally{get('exp-pair').disabled=false}};
get('exp-unpair').onclick=async()=>{dataOn=false;cameraOn=false;ui();gpsStop();stopStream();const ok=await publish();key='';store.del('expedition-key');store.del('expedition-data');store.del('expedition-camera');ui();note(ok?'Desvinculado':'Desvinculado · servidor ficará offline por tempo limite')};
ui();if(key){gpsStart();publish();camStatus.textContent=cameraOn?'Câmera: aguardando espectador':'Câmera desligada'}setInterval(()=>{gpsRecover();if(key&&(dataOn||cameraOn||needsRetry))publish()},8000);setInterval(viewers,3500);setInterval(()=>{updateCamIndicator();return frame()},1100);
const resume=()=>{if(!document.hidden&&key){gpsStart();gpsRecover();publish()}};
document.addEventListener('visibilitychange',resume);window.addEventListener('online',resume);window.addEventListener('offline',()=>{lastFrameSentAt=0;updateCamIndicator()});
})();
