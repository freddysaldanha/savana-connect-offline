(() => {
'use strict';
const $=id=>document.getElementById(id), uuid=part=>'0000'+part+'-0000-1000-8000-00805f9b34fb', serviceId=uuid('18f0');
const encoder=new TextEncoder(),decoder=new TextDecoder(), wait=ms=>new Promise(r=>setTimeout(r,ms));
const start=$('start'), stop=$('stop'), save=$('save'), status=$('status'), storage=$('storage');
const instrumentMode=document.body.dataset.captureMode==='instruments';
// OBDb Mitsubishi-Triton, CC BY-SA 4.0: https://github.com/OBDb/Mitsubishi-Triton/blob/main/signalsets/v3/default.json
// 2018 test vectors: https://github.com/OBDb/Mitsubishi-Triton/tree/main/tests/test_cases/2018/commands
// Candidate addresses from the fifth-generation Triton; not yet verified on this Savana.
// 01, 21 and 22 are read-only services; explicit allowlists, no session/security/actuator commands.
const INSTRUMENT_PLAN=[
 {module:'Painel · combustível',tx:'6A0',rx:'514',fc1:true,reads:['21A3'],priority:true},
 {module:'Climatização · temperatura externa',tx:'688',rx:'511',fc1:true,reads:['2111'],priority:true},
 {module:'Câmbio · lock-up e temperaturas',tx:'7E1',rx:'7E9',reads:['2103','2102','2105'],priority:true},
 {module:'Painel · referências',tx:'6A0',rx:'514',fc1:true,reads:['21AD','21AF','21BC']},
 {module:'Climatização · referências',tx:'688',rx:'511',fc1:true,reads:['2110','2123','2134']},
 {module:'Motor · referências',tx:'7E0',rx:'7E8',reads:['010C','0105','010F','0120','0140','012F','0146']},
];
const INSTRUMENT_SOURCE={name:'OBDb Mitsubishi-Triton',url:'https://github.com/OBDb/Mitsubishi-Triton/blob/main/signalsets/v3/default.json',license:'CC BY-SA 4.0',validation:'Triton 2018; compatibilidade com esta Savana pendente'};
const INSTRUMENT_FILTERS=[['4A0','7FF'],['511','7FF'],['514','7FF'],['400','700'],['600','700'],['500','700'],['347','7FF'],['212','7FF'],['312','7FF'],['424','7FF'],['3AC','7FF'],['365','7FF']];
const ALLOWED_OBD=new Set(['010C','010D','0104','010B','010F','0105','0149','0123','0133','2102','2103','2105']);
const PRIORITY=['418','218','338','308','6F0','6F1','6FE','608'];
// Narrow the previous fast groups (0x2xx/0x3xx) to avoid overflow.
const GROUPS=[['000','700'],['100','700'],['200','7C0'],['240','7C0'],['280','7C0'],['2C0','7C0'],['300','7C0'],['340','7C0'],['380','7C0'],['3C0','7C0'],['400','700'],['500','700'],['600','700'],['700','700']];
let report=null,running=false,stopRequested=false,readyAt=0,deadline=0,ids=new Set(),ticker,downloadUrl,dbPromise;
const fmt=n=>n.toLocaleString('pt-BR');
const time=n=>`${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`;
function bounded(promise,ms,label){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' sem resposta.')),ms);})]).finally(()=>clearTimeout(timer));}
function render(){if(!report)return;const end=running?Date.now():(report.endedAt?Date.parse(report.endedAt):Date.now());const elapsed=readyAt?Math.max(0,Math.floor((end-readyAt)/1000)):0;$('time').textContent=time(elapsed)+' / '+time(report.durationSec);$('progress').value=Math.min(100,elapsed/report.durationSec*100);$('frames').textContent=fmt(report.frameCount);$('ids').textContent=fmt(ids.size);$('obd').textContent=fmt(report.obdSnapshots.length);}
function frameIds(raw,filter,mask){const matching=[];for(const line of raw.split(/[\r\n]+/)){const m=line.trim().match(/^([0-9A-F]{3})\s+[0-9A-F]{2}(?:\s+[0-9A-F]{2}){0,7}$/i);if(m&&(parseInt(m[1],16)&parseInt(mask,16))===(parseInt(filter,16)&parseInt(mask,16)))matching.push(m[1].toUpperCase());}return matching;}
function countCapture(c){const found=frameIds(c.raw,c.filter,c.mask);for(const id of found)ids.add(id);report.frameCount+=found.length;c.frameCount=found.length;c.bufferFull=/BUFFER\s+FULL/i.test(c.raw);if(c.bufferFull)report.bufferFullCount++;}
function adapterSession(reader,writer){
 let pending,monitorFeed;
 const write=bytes=>bounded(Promise.resolve().then(()=>writer.properties?.write&&!writer.properties?.writeWithoutResponse&&writer.writeValueWithResponse?writer.writeValueWithResponse(bytes):writer.properties?.writeWithoutResponse&&writer.writeValueWithoutResponse?writer.writeValueWithoutResponse(bytes):writer.writeValueWithResponse?writer.writeValueWithResponse(bytes):writer.writeValue(bytes)),4500,'Escrita Bluetooth');
 const onData=e=>{const chunk=decoder.decode(e.target.value);if(monitorFeed){monitorFeed(chunk);return;}if(!pending)return;pending.raw+=chunk;const p=pending.raw.indexOf('>');if(p>=0)pending.finish(null,pending.raw.slice(0,p).trim());};
 reader.addEventListener('characteristicvaluechanged',onData);
 async function query(command){if(pending||monitorFeed)throw new Error('Sessão ocupada.');let finish;const answer=new Promise((resolve,reject)=>{const timer=setTimeout(()=>finish(new Error('Tempo de resposta esgotado: '+command)),4500);finish=(error,value)=>{if(pending?.finish!==finish)return;clearTimeout(timer);pending=undefined;error?reject(error):resolve(value);};pending={raw:'',finish};});try{const [raw]=await Promise.all([answer,write(encoder.encode(command+'\r'))]);return raw;}catch(e){finish(e);throw e;}}
 async function monitor(ms,shouldStop){let raw='',marks=[],prompt=false,interrupted=false,truncated=false,error;const began=Date.now();monitorFeed=chunk=>{const at=Date.now(),available=Math.max(0,200000-raw.length),part=chunk.slice(0,available);if(part){marks.push([at,raw.length,part.length]);raw+=part;}if(part.length<chunk.length)truncated=true;if(chunk.includes('>'))prompt=true;};try{await write(encoder.encode('ATMA\r'));const end=Date.now()+ms;while(!prompt&&!shouldStop()&&Date.now()<end)await wait(80);if(!prompt){interrupted=true;await write(encoder.encode('\r'));const endStop=Date.now()+3000;while(!prompt&&Date.now()<endStop)await wait(80);}}catch(e){error=e.message;}finally{monitorFeed=undefined;}return {raw,chunkMarks:marks,chunks:marks.length,prompt,interrupted,truncated,elapsedMs:Date.now()-began,...(error?{error}:{})};}
 return {query,monitor,detach(){reader.removeEventListener('characteristicvaluechanged',onData);}};
}
function openDb(){if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{try{const req=indexedDB.open(instrumentMode?'savana-instruments':'savana-can-extended',1);req.onupgradeneeded=()=>req.result.createObjectStore('reports');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('Banco bloqueado'));}catch(e){reject(e);}});return bounded(dbPromise,1500,'Armazenamento local');}
async function checkpoint(){try{const db=await openDb();await bounded(new Promise((resolve,reject)=>{const tx=db.transaction('reports','readwrite');tx.objectStore('reports').put(report,'latest');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);}),2000,'Salvamento local');storage.textContent='Gravação salva neste aparelho.';}catch{storage.textContent='Salvamento local indisponível. Exporte antes de fechar.';}}
async function recover(){try{const db=await openDb();const item=await bounded(new Promise((resolve,reject)=>{const req=db.transaction('reports').objectStore('reports').get('latest');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);}),1500,'Recuperação local');if(running||report||!item)return;report=item;ids=new Set(item.captures.flatMap(c=>frameIds(c.raw,c.filter,c.mask)));readyAt=Date.parse(item.captureStartedAt||item.at);if(!report.endedAt){report.endedAt=item.lastCheckpointAt||item.at;report.completion='interrupted';}showResult('Última captura disponível para exportar.');}catch{}}
function getObd(response,pid,bytes=1){const compact=response?.replace(/[^\S\r\n]/g,'').toUpperCase()||'';const m=compact.match(new RegExp('(?:^|[\\r\\n])41'+pid+'([0-9A-F]{'+bytes*2+'})(?:$|[\\r\\n])'));return m?parseInt(m[1],16):null;}
function payload(raw,cmd){const parts=[...raw.matchAll(/(?:^|[\r\n])[0-9A-F]:\s*([0-9A-F ]+)/gi)];const text=(parts.length?parts.map(x=>x[1]).join(''):raw).replace(/\s/g,'').toUpperCase();if(!text.startsWith('61'+cmd.slice(2))||!/^(?:[0-9A-F]{2})+$/.test(text))return [];return (text.slice(4).match(/../g)||[]).map(x=>parseInt(x,16));}
function decode(snapshot){const q=Object.fromEntries(snapshot.reads.map(x=>[x.command,x]));const rpm=getObd(q['010C']?.raw,'0C',2),spd=getObd(q['010D']?.raw,'0D'),p=payload(q['2102']?.raw||'','2102'),p3=payload(q['2103']?.raw||'','2103');const val={rpm:rpm==null?null:rpm/4,speedKmh:spd,shaftRpm:p.length>=3?(p[1]*256+p[2])/2:null,outputShaftRaw:p.length>=5?p[3]*256+p[4]:null,boxTempC:p.length>=7?p[6]-50:null,boxTempPipeC:p.length>=6&&p[5]!==255?p[5]-50:null,boxTempPanC:p.length>=7&&p[6]!==255?p[6]-50:null,gearCode:p.length>=10?p[9]:null,lockupSolenoidCandidate:p3[0]===0||p3[0]===1?p3[0]:null,lockupDutyCandidatePct:p3.length>=2?p3[1]*100/255:null};if(val.rpm!==null&&val.shaftRpm!==null){val.slipRpm=val.rpm-val.shaftRpm;val.rpmBoxDeltaMs=q['2102'].receivedAt-q['010C'].receivedAt;}return val;}
// Decode only a positive response from the expected module. Preserve the entire raw reply.
function instrumentPayload(raw,cmd,rx){
 const expected='61'+cmd.slice(2);
 const lines=raw.toUpperCase().split(/[\r\n]+/).map(x=>x.replace(/\s/g,'')).filter(Boolean);
 // Header-on ISO-TP: accept single-frame and consecutive frames, with or without DLC.
 for(let i=0;i<lines.length;i++){
  let line=lines[i];if(!line.startsWith(rx))continue;
  let hex=line.slice(rx.length);
  if(hex.length%2===1&&/^[0-8]/.test(hex))hex=hex.slice(1);
  if(!/^(?:[0-9A-F]{2})+$/.test(hex))continue;
  if(hex.startsWith(expected))return (hex.slice(4).match(/../g)||[]).map(x=>parseInt(x,16));
  const pci=parseInt(hex.slice(0,2),16);
  if(pci>0&&pci<8&&hex.slice(2,6)===expected&&hex.length>=2+2*pci)return (hex.slice(6,2+2*pci).match(/../g)||[]).map(x=>parseInt(x,16));
  if((pci&240)!==16||hex.slice(4,8)!==expected)continue;
  const len=parseInt(hex.slice(0,4),16)&4095;
  let body=hex.slice(4),seq=1;
  for(let k=i+1;k<lines.length&&body.length<len*2;k++){
   if(!lines[k].startsWith(rx))continue;
   let next=lines[k].slice(rx.length);
   if(next.length%2===1&&/^[0-8]/.test(next))next=next.slice(1);
   if(!next.startsWith('2'+(seq%16).toString(16).toUpperCase()))break;
   body+=next.slice(2);seq++;
  }
  if(body.length>=len*2)return (body.slice(4,len*2).match(/../g)||[]).map(x=>parseInt(x,16));
 }
 return [];
}
function decodeInstrument(snap){
 const out={};
 for(const r of snap.reads){
  const p=instrumentPayload(r.raw,r.command,snap.responseId);
  if(r.command==='21A3'&&snap.requestId==='6A0'&&p.length>=3){out.fuelRaw=p[2];const v=p[2]-16;out.fuelCandidatePct=p[2]>=16&&p[2]<=127?Math.min(100,v):null;}
  if(r.command==='2111'&&snap.requestId==='688'&&p.length){out.ambientRaw=p[0];const v=p[0]/2-40;out.ambientCandidateC=v>=-40&&v<=87.5?v:null;}
  if(r.command==='2102'&&snap.requestId==='7E1'&&p.length>=7){out.boxTempPipeC=p[5]===255?null:p[5]-50;out.boxTempPanC=p[6]===255?null:p[6]-50;out.shaftRpm=(p[1]*256+p[2])/2;}
  if(r.command==='2103'&&snap.requestId==='7E1'&&p.length>=2){out.lockupSolenoidCandidate=p[0]===0||p[0]===1?p[0]:null;out.lockupDutyCandidatePct=p[1]*100/255;}
 }
 return out;
}
function collectCandidates(){return Object.assign({},...report.obdSnapshots.map(s=>s.decoded||{}));}
function showResult(message){status.textContent=message;save.disabled=!report;stop.hidden=true;start.disabled=!navigator.bluetooth?.requestDevice;$('options').disabled=false;render();$('reportDetails').hidden=false;$('summary').textContent=JSON.stringify({inicio:report.at,fim:report.endedAt,conclusao:report.completion,mensagensCAN:report.frameCount,ids:[...ids].sort(),blocos:report.captures.length,leiturasOBD:report.obdSnapshots.length,...(instrumentMode?{candidatos:collectCandidates()}:{}),bufferFull:report.bufferFullCount,erro:report.error},null,2);}
start.addEventListener('click',async()=>{
 if(running)return;const temp=$('temp');if(!temp.checkValidity()){status.textContent='Informe uma temperatura válida ou deixe em branco.';return;}
 if(downloadUrl){URL.revokeObjectURL(downloadUrl);downloadUrl=undefined;}$('download').hidden=true;$('reportDetails').hidden=true;readyAt=0;deadline=0;ids=new Set();stopRequested=false;running=true;start.disabled=true;save.disabled=true;stop.hidden=false;stop.disabled=false;$('options').disabled=true;
 report={version:3,mode:instrumentMode?'instrument-diagnostics':'extended-can-obd',appVersion:instrumentMode?'2.23':'2.20',at:new Date().toISOString(),durationSec:Number($('duration').value),panelC:temp.value===''?null:Number(temp.value),notes:$('notes').value.trim(),...(instrumentMode?{fuelPanel:$('fuel').value.trim(),testPlan:INSTRUMENT_PLAN,reference:INSTRUMENT_SOURCE}:{}),frameCount:0,bufferFullCount:0,captures:[],obdSnapshots:[],adapterCommands:[],completion:'running'};render();
 let device,session,promptSafe=false,mode,header;
 const ended=()=>stopRequested||(deadline&&Date.now()>=deadline);
 async function query(c){promptSafe=false;const sentAt=Date.now();try{const raw=await session.query(c);promptSafe=true;return {command:c,sentAt,receivedAt:Date.now(),header,raw};}catch(e){if(c.startsWith('AT'))report.adapterCommands.push({command:c,sentAt,receivedAt:Date.now(),error:e.message});throw e;}}
 async function setup(c){const r=await query(c);report.adapterCommands.push(r);if(!/\bOK\b/i.test(r.raw))throw new Error('Adaptador recusou '+c+': '+r.raw);if(c.startsWith('ATSH'))header=c.slice(4);}
 async function switchMode(next){if(mode===next)return;for(const c of next==='passive'?['ATCRA','ATCSM1','ATH1','ATS1','ATCAF0']:['ATCRA','ATCAF1','ATCFC1','ATH0','ATS0'])await setup(c);mode=next;}
 async function snapshot(){
  await switchMode('obd');const snap={at:Date.now(),reads:[]};report.obdSnapshots.push(snap);
  async function read(c){if(!ALLOWED_OBD.has(c))throw new Error('Consulta não autorizada: '+c);snap.reads.push(await query(c));}
  await setup('ATSH7E0');for(const c of ['010D','0104','010B','010F','0105','0149','0123','0133','010C'])await read(c);await setup('ATSH7E1');for(const c of ['2102','2103','2105'])await read(c);snap.decoded=decode(snap);snap.endedAt=Date.now();render();
 }
 async function instruments(){
  let customFlowActive=false;
  async function resetFlow(){try{await setup('ATFCSM0');customFlowActive=false;}catch(e){if(customFlowActive||!promptSafe||!e.message.startsWith('Adaptador recusou'))throw e;}}
  await switchMode('obd');await setup('ATH1');await setup('ATS1');
  for(const mod of INSTRUMENT_PLAN){
   if(ended())break;
   status.textContent='Consultando '+mod.module+'…';
   const snap={at:Date.now(),module:mod.module,requestId:mod.tx,responseId:mod.rx,reads:[]};report.obdSnapshots.push(snap);
   await setup('ATSH'+mod.tx);
   // Custom response address (not always request+8); custom flow-control header
   // for the OBDb fc=1 profiles. Fall back to automatic mode if the Vgate rejects it.
   try{await setup(mod.rx?'ATCRA'+mod.rx:'ATCRA');}
   catch(e){if(!promptSafe||!e.message.startsWith('Adaptador recusou ATCRA'))throw e;await setup('ATCRA');snap.filterFallback=true;}
   if(mod.fc1){
    try{for(const c of ['ATFCSH'+mod.tx,'ATFCSD300000','ATFCSM1'])await setup(c);customFlowActive=true;snap.flowControl='custom';}
    catch(e){if(!promptSafe||!e.message.startsWith('Adaptador recusou'))throw e;snap.flowControl='automatic-fallback';await resetFlow();}
   }else await resetFlow();
   for(const cmd of mod.reads){
    if(ended())break;
    if(!/^(?:01[0-9A-F]{2}|21[0-9A-F]{2})$/.test(cmd))throw new Error('Consulta não autorizada: '+cmd);
    snap.reads.push(await query(cmd));
    snap.decoded=decodeInstrument(snap);
    report.instrumentCandidates=collectCandidates();
    report.lastCheckpointAt=new Date().toISOString();render();
   }
   snap.endedAt=Date.now();render();
   status.textContent=mod.module+' concluído; '+report.obdSnapshots.length+' módulo(s).';
   await checkpoint();
  }
  await resetFlow();
 }
 const priority=PRIORITY.map(id=>[id,'7FF']);
 // Interleave all groups with priority IDs; re-run for the full capture duration.
 const plan=[];GROUPS.forEach((group,i)=>{plan.push(group);if(i%2===0)plan.push(priority[(i/2)%priority.length]);});plan.push(priority[7]);
 const splitQueue=[];const splits=new Set();
 function scheduleSplit(filter,mask){const tag=filter+':'+mask;if(splits.has(tag)||splitQueue.length>24)return;splits.add(tag);const f=parseInt(filter,16);let next,step;if(mask==='700'){next='7C0';step=64;}else if(mask==='7C0'){next='7F0';step=16;}else return;for(let i=0;i<4;i++)splitQueue.push([(f+i*step).toString(16).toUpperCase().padStart(3,'0'),next]);}
 try{
  status.textContent='Selecione IOS-Vlink no Bluefy.';device=await navigator.bluetooth.requestDevice({filters:[{namePrefix:'IOS-Vlink'},{namePrefix:'IOS-VLINK'},{namePrefix:'iOS-Vlink'},{services:[serviceId]}],optionalServices:[serviceId]});
  if(stopRequested)throw new Error('Encerrado antes da conexão.');
  const gatt=await bounded(device.gatt.connect(),12000,'Conexão Bluetooth');const group=await bounded(gatt.getPrimaryService(serviceId),6000,'Serviço OBD');const reader=await bounded(group.getCharacteristic(uuid('2af0')),6000,'Leitura Bluetooth'),writer=await bounded(group.getCharacteristic(uuid('2af1')),6000,'Escrita Bluetooth');session=adapterSession(reader,writer);await bounded(reader.startNotifications(),6000,'Notificações Bluetooth');
  status.textContent='Preparando adaptador. Somente leitura.';
  for(const c of ['ATE0','ATL0','ATCSM1','ATSP6','ATST32','ATCRA'])await setup(c);
  readyAt=Date.now();deadline=readyAt+report.durationSec*1000;report.captureStartedAt=new Date(readyAt).toISOString();ticker=setInterval(render,500);
  let cursor=0,blocks=0;await checkpoint();
  if(instrumentMode){await instruments();if(!ended())status.textContent='Consultas concluídas. Capturando CAN de carroceria…';}
  while(!ended()){
    if(!instrumentMode&&blocks%3===0){status.textContent='Gravando referências OBD do motor e câmbio…';await snapshot();if(ended())break;}
    await switchMode('passive');
    const [filter,mask]=instrumentMode?(splitQueue.length?splitQueue.shift():INSTRUMENT_FILTERS[cursor++%INSTRUMENT_FILTERS.length]):splitQueue.length&&blocks%2===1?splitQueue.shift():plan[cursor++%plan.length];
    status.textContent=`Monitorando CAN ${filter} / ${mask} · captura automática`;
    await setup('ATCF'+filter);await setup('ATCM'+mask);if(ended())break;
    const at=Date.now();promptSafe=false;const raw=await session.monitor(Math.min(instrumentMode?850:2200,Math.max(0,deadline-at)),ended);promptSafe=raw.prompt&&!raw.error;const capture={filter,mask,at,...raw};report.captures.push(capture);countCapture(capture);blocks++;render();
    report.lastCheckpointAt=new Date().toISOString();if(blocks%3===0)await checkpoint();
    if(!promptSafe)throw new Error('O monitor não retornou ao prompt. Desconecte e reconecte o Vgate antes de voltar à telemetria.');
    if(capture.bufferFull)scheduleSplit(filter,mask);
    if(/(?:^|[\r\n])\?(?:[\r\n]|$)/.test(capture.raw))throw new Error('O adaptador recusou o monitoramento CAN.');
  }
  report.completion=stopRequested?'stopped':'completed';
 }catch(e){report.error=e.message;report.completion=stopRequested?'stopped':'partial';}
 finally{
  clearInterval(ticker);status.textContent='Finalizando e liberando adaptador…';
  if(promptSafe&&session&&device?.gatt.connected){try{try{await setup('ATFCSM0');}catch(e){if(!promptSafe||!e.message.startsWith('Adaptador recusou'))throw e;report.flowCleanupWarning=e.message;}for(const c of ['ATCRA','ATCAF1','ATCFC1','ATS0','ATH0','ATSH7E0'])await setup(c);}catch(e){report.cleanupError=e.message;}}
  session?.detach();try{device?.gatt.disconnect();}catch{}
  report.endedAt=new Date().toISOString();report.uniqueIds=[...ids].sort();running=false;await checkpoint();
  showResult(report.error?'Captura parcial: '+report.error+' Exporte o JSON.':`Captura encerrada. ${fmt(report.frameCount)} mensagens CAN e ${fmt(report.obdSnapshots.length)} grupos OBD; exporte o JSON.`);
 }
});
stop.addEventListener('click',()=>{stopRequested=true;stop.disabled=true;status.textContent='Encerrando ao concluir a leitura atual…';});
$('home').addEventListener('click',e=>{if(running){e.preventDefault();status.textContent='Encerre a captura antes de voltar.';}});
save.addEventListener('click',async()=>{
 if(!report||running)return;const file=new File([JSON.stringify(report)],(report.mode==='instrument-diagnostics'?'savana-instrumentos-':'savana-can-ampliada-')+(report.endedAt||new Date().toISOString()).replace(/[:.]/g,'-')+'.json',{type:'application/json'});
 if(downloadUrl)URL.revokeObjectURL(downloadUrl);downloadUrl=URL.createObjectURL(file);const a=$('download');a.href=downloadUrl;a.download=file.name;a.hidden=false;
 try{if(navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]}))){await navigator.share({files:[file]});return;}}catch(e){if(e.name==='AbortError')return;}a.click();
});
if(!navigator.bluetooth?.requestDevice){start.disabled=true;status.textContent='Abra esta página no Bluefy para usar Bluetooth.';}
recover();
})();
