import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const H=3600, M=1800, fields=['o','h','l','c','v'];
const pairs=['USDJPY','EURUSD','GBPUSD','AUDJPY','EURJPY','GBPJPY'];
const comparison=(a,b)=>fields.filter(k=>a[k]!==b[k]).map(field=>({field,left:a[field],right:b[field]}));
const safeTime=t=>Number.isSafeInteger(t)&&t>=0&&t<=253402300799;
const maxSkew=900000;
function readSnapshot(d,pair,tf){
 const at=Date.parse(d?.capturedAt), expectedPath=`public/data/${pair}/${tf}.json`;
 if(!d||d.pair!==pair||d.tf!==tf||!['dukascopy','yahoo-fallback'].includes(d.provider)||
 !/^[a-f0-9]{40}$/.test(d.commit??'')||d.path!==expectedPath||d.side!=='bid'||d.clock!=='UTC'||
 !Number.isFinite(at)||new Date(at).toISOString()!==d.capturedAt||!Array.isArray(d.bars)||d.bars.length>10000)
   return {error:'snapshot-provenance-invalid'};
 const step=tf==='h1'?H:M, bars=new Map();
 for(const b of d.bars){
  if(!safeTime(b?.t)||b.t%step||bars.has(b.t)||!fields.every(k=>Number.isFinite(b[k])))
   return {error:'invalid-or-duplicate-candle'};
  if(Math.min(b.o,b.h,b.l,b.c)<=0||b.l>Math.min(b.o,b.c)||b.h<Math.max(b.o,b.c)||
     b.v<0||!Number.isSafeInteger(b.v))return {error:'invalid-ohlcv'};
  bars.set(b.t,b);
 }
 return {at,bars};
}
/** Report only. Caller must attest immutable source bytes and metadata. */
export function report(input){
 const {pair,priorH1,candidateH1,candidateM30,expectedUtcOpens}=input??{};
 const meta=d=>d?Object.fromEntries(['pair','tf','commit','provider','side','clock','path','capturedAt'].map(k=>[k,d[k]])):null;
 const output={mode:'shadow-report-only',pair,provenance:{priorH1:meta(priorH1),candidateH1:meta(candidateH1),candidateM30:meta(candidateM30)},warnings:[],rows:[]};
 if(!pairs.includes(pair)||!Array.isArray(expectedUtcOpens)||expectedUtcOpens.length<1||expectedUtcOpens.length>3000||
 new Set(expectedUtcOpens).size!==expectedUtcOpens.length||expectedUtcOpens.some(t=>!safeTime(t)||t%H)){
  output.warnings.push('invalid-report-window');return output;
 }
 const prev=priorH1?readSnapshot(priorH1,pair,'h1'):null;
 const next=readSnapshot(candidateH1,pair,'h1');
 const m=candidateM30?readSnapshot(candidateM30,pair,'m30'):null;
 if(next.error){output.warnings.push(next.error);return output;}
 for(const [name,s] of [['priorH1',prev],['candidateM30',m]])if(s?.error)output.warnings.push(name+':'+s.error);
 if(prev&&!prev.error&&prev.at>next.at)output.warnings.push('candidate-capture-regressed');
 if(prev&&!prev.error&&priorH1.provider!==candidateH1.provider)output.warnings.push('prior-provider-changed');
 if(prev&&!prev.error&&prev.bars.size&&next.bars.size&&Math.max(...next.bars.keys())<Math.max(...prev.bars.keys()))
   output.warnings.push('candidate-tail-regressed');
 for(const t of [...expectedUtcOpens].sort((a,b)=>a-b)){
  const end=(t+H)*1000,h=next.bars.get(t);
  const row={t,candidate:h?end<=next.at?'closed':'forming':end<=next.at?'missing-closed':'not-yet-closed',overlap:'not-assessed',witness:'not-assessed'};
  output.rows.push(row);
  if(row.candidate!=='closed')continue;
  const old=prev?.bars?.get(t);
  if(prev?.error)row.overlap='invalid-prior';
  else if(!prev)row.overlap='prior-unavailable';
  else if(prev.at>next.at)row.overlap='prior-after-candidate';
  else if(priorH1.provider!=='dukascopy'||candidateH1.provider!=='dukascopy')row.overlap='fallback-or-provider-change';
  else if(!old)row.overlap=t*1000>=prev.at?'new-since-prior':end>prev.at?'newly-closed-prior-in-progress':'prior-missing';
  else if(end>prev.at)row.overlap='prior-forming';
  else{
   const changed=comparison(old,h);
   row.overlap=changed.length?'closed-revision':'closed-unchanged';
   if(changed.length)row.revision=changed;
  }
  if(candidateH1.provider!=='dukascopy'||candidateM30&&candidateM30.provider!=='dukascopy')row.witness='fallback-or-provider-change';
  else if(!m)row.witness='m30-unavailable';
  else if(m.error)row.witness='invalid-m30';
  else if(candidateM30.commit!==candidateH1.commit||Math.abs(m.at-next.at)>maxSkew)row.witness='unaligned-refresh';
  else if(end>m.at)row.witness='m30-not-yet-closed';
  else {
   const a=m.bars.get(t),b=m.bars.get(t+M);
   if(!a||!b)row.witness='m30-missing';
   else if(!Number.isSafeInteger(a.v+b.v))row.witness='m30-volume-overflow';
   else{
    const changed=comparison(h,{o:a.o,h:Math.max(a.h,b.h),l:Math.min(a.l,b.l),c:b.c,v:a.v+b.v});
    row.witness=changed.length?'h1-m30-disagreement':'match';
    if(changed.length)row.disagreement=changed;
   }
  }
 }
 return output;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{if(process.argv.length!==3)throw Error('usage: node shadow.mjs case.json');
  console.log(JSON.stringify(report(JSON.parse(await readFile(process.argv[2],'utf8'))),null,2));
 }catch(e){console.error(e.message);process.exitCode=2;}
}
