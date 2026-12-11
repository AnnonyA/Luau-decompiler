import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [api,dir,previous,section='gauntlet'] = process.argv.slice(2);
const {instructionWidth, opcodeDescriptor}=await import(pathToFileURL(api));
const ledger=JSON.parse(fs.readFileSync(previous));
const rows=[];
for(const line of fs.readFileSync(dir+'/pairs.tsv','utf8').trim().split('\n')){
  const [seed,profile]=line.split(/\s+/);
  const paths=['official','candidate'].map(side=>dir+'/'+seed+'--'+profile+'/'+side);
  const files=(p,pred)=>fs.readdirSync(p,{recursive:true}).filter(pred);
  const find=(p,pred)=>{const matches=files(p,pred);assert.equal(matches.length,1);return p+'/'+matches[0];};
  const [a,b]=paths.map(p=>fs.readFileSync(find(p,x=>x.startsWith('input-'))));
  assert.deepEqual(a,b);
  const statuses=paths.map(p=>{
    const report=JSON.parse(fs.readFileSync(p+'/verdict.json'));
    assert.deepEqual(report.profiles,[profile]);assert.equal(report.cases,1);
    const totals=Object.entries(report.totals.luvex);assert.equal(totals.length,1);assert.equal(totals[0][1],1);
    const detail=files(p,x=>x.endsWith('/detail.txt'));
    return {status:totals[0][0],detail:detail.length===1?fs.readFileSync(p+'/'+detail[0],'utf8').trim():null};
  });
  const row=ledger.find(x=>x.section===section&&x.case==='nasty'+seed&&x.profile===profile);
  assert.ok(row && statuses[0].status==='refused' && !row.latest_pair && !row.prior_verified);
  const [official,candidate]=statuses;
  row.latest_pair={input_sha256:createHash('sha256').update(a).digest('hex'),bytes:a.length,official,candidate};
  const m=official.detail.match(/instruction count (\d+) exceeds limit (\d+) \(offset (\d+)\)/);
  if(m){
    const [words,limit,offset]=m.slice(1).map(Number);
    assert.ok(offset+words*4<=a.length);
    let pc=0,operations=0;
    while(pc<words){const op=a[offset+pc*4];assert.ok(opcodeDescriptor(op));pc+=instructionWidth(op);operations++;}
    assert.equal(pc,words);
    row.latest_pair.opcode_count={words,limit,offset,operations,aux_words:words-operations};
  }
  rows.push(row);
}
fs.writeFileSync(dir+'/inventory.json',JSON.stringify(ledger,null,2)+'\n');
console.log(JSON.stringify(rows,null,2));
