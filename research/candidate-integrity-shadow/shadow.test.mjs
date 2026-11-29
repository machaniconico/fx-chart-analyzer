import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {report} from './shadow.mjs';
const data=name=>JSON.parse(readFileSync(new URL('./'+name+'.json',import.meta.url)));
const iso=(t,minutes=0)=>new Date((t+minutes*60)*1000).toISOString();
const one=()=>{
 const f=data('november').USDJPY;
 f.expectedUtcOpens=[f.expectedUtcOpens[1]];
 return f;
};
for(const pair of ['USDJPY','EURUSD','GBPUSD'])test(pair+' pinned retained closed revisions and new discrepancies',()=>{
 const f=data('november')[pair],before=JSON.stringify(f),x=report(f);
 assert.equal(JSON.stringify(f),before);
 assert.deepEqual(x.warnings,[]);
 assert.deepEqual(x.rows.map(r=>r.overlap),['closed-revision','closed-revision','newly-closed-prior-in-progress','new-since-prior','new-since-prior']);
 assert.deepEqual(x.rows.map(r=>r.witness),['h1-m30-disagreement','h1-m30-disagreement','h1-m30-disagreement','h1-m30-disagreement','match']);
 assert(x.rows.slice(0,2).every(r=>r.revision.length===1&&r.revision[0].field==='o'));
 assert(x.rows.slice(0,4).every(r=>r.disagreement.length===1&&r.disagreement[0].field==='o'));
 assert(Date.parse(x.provenance.priorH1.capturedAt)>(x.rows[1].t+3600)*1000);
});
test('August regressed recent tail reports missing H1 rather than inferring defect or replacing from M30',()=>{
 const x=report(data('august'));assert(x.warnings.includes('candidate-tail-regressed'));
 assert.equal(x.rows[0].candidate,'missing-closed');assert.equal(x.rows[0].witness,'not-assessed');
});
test('forming candidate and formerly forming prior are not revisions',()=>{
 const f=one(),t=f.expectedUtcOpens[0];
 f.candidateH1.capturedAt=iso(t,45);
 assert.equal(report(f).rows[0].candidate,'forming');
 f.candidateH1.capturedAt=iso(t,70);f.priorH1.capturedAt=iso(t,45);
 assert.equal(report(f).rows[0].overlap,'prior-forming');
});
test('H1 closed at exact hour boundary, but unclosed M30 witness is not a disagreement',()=>{
 const f=one(),t=f.expectedUtcOpens[0];
 f.candidateH1.capturedAt=iso(t,60);f.candidateM30.capturedAt=iso(t,59);
 assert.equal(report(f).rows[0].candidate,'closed');assert.equal(report(f).rows[0].witness,'m30-not-yet-closed');
});
test('missing M30 half is a coverage finding, not a disagreement',()=>{
 const f=one();f.candidateM30.bars=f.candidateM30.bars.filter(b=>b.t!==f.expectedUtcOpens[0]+1800);
 assert.equal(report(f).rows[0].witness,'m30-missing');
});
test('different commit or excessive capture skew is not a same-refresh comparison',()=>{
 for(const variant of ['commit','skew']){
  const f=one();
  if(variant==='commit')f.candidateM30.commit='a'.repeat(40);
  else f.candidateM30.capturedAt=new Date(Date.parse(f.candidateH1.capturedAt)+901000).toISOString();
  assert.equal(report(f).rows[0].witness,'unaligned-refresh');
 }
});
test('explicit Yahoo fallback or mixed historical origin does not produce a canonical difference',()=>{
 const f=one();f.candidateH1.provider='yahoo-fallback';
 const x=report(f);assert(x.warnings.includes('prior-provider-changed'));
 assert.equal(x.rows[0].overlap,'fallback-or-provider-change');assert.equal(x.rows[0].witness,'fallback-or-provider-change');
});
test('invalid UTC metadata, duplicate and unaligned timestamps fail diagnostically',()=>{
 for(const change of [f=>f.candidateH1.capturedAt='2026-11-20T01:25:00',f=>f.candidateH1.bars.push(f.candidateH1.bars[0]),f=>f.candidateH1.bars[0].t++]){
  const f=one();change(f);const x=report(f);assert.equal(x.rows.length,0);assert.equal(x.warnings.length,1);
 }
});
test('reverse chronological captures cannot establish revisions',()=>{
 const f=one();f.priorH1.capturedAt=new Date(Date.parse(f.candidateH1.capturedAt)+1).toISOString();
 const x=report(f);assert(x.warnings.includes('candidate-capture-regressed'));assert.equal(x.rows[0].overlap,'prior-after-candidate');
});
test('absence during an in-progress prior hour is not missing coverage after a valid close',()=>{
 const f=one(),t=f.expectedUtcOpens[0];f.priorH1.bars=f.priorH1.bars.filter(b=>b.t!==t);
 f.priorH1.capturedAt=iso(t,59);
 assert.equal(report(f).rows[0].overlap,'newly-closed-prior-in-progress');
 f.priorH1.capturedAt=iso(t,60);
 assert.equal(report(f).rows[0].overlap,'prior-missing');
});
test('invalid price side or missing M30 is never a match',()=>{
 const f=one();f.candidateM30.side='ask';
 assert.equal(report(f).rows[0].witness,'invalid-m30');
 delete f.candidateM30;
 assert.equal(report(f).rows[0].witness,'m30-unavailable');
});
