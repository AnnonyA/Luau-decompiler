import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const [api,dir] = process.argv.slice(2);
const {instructionWidth, opcodeDescriptor} = await import(pathToFileURL(api));
const rows=[];
for(const name of fs.readdirSync(dir).filter(x=>/^\d+--/.test(x))){
  const p=dir+'/'+name, a=p+'/official', b=p+'/candidate';
  const file=(side,pred)=>fs.readdirSync(side,{recursive:true}).filter(pred);
  const get=(side,pred)=>{const it=file(side,pred);assert.equal(it.length,1);return fs.readFileSync(side+'/'+it[0]);};
  const x=get(a,s=>s.startsWith('input-')), y=get(b,s=>s.startsWith('input-'));
  assert.deepEqual(x,y);
  const da=get(a,s=>s.endsWith('/detail.txt')).toString().trim();
  const db=get(b,s=>s.endsWith('/detail.txt')).toString().trim();
  assert.equal(da,db);
  const m=db.match(/instruction count (\d+) exceeds limit (\d+) \(offset (\d+)\)/);
  assert.ok(m);
  const [words,limit,offset]=m.slice(1).map(Number);
  assert.ok(offset+words*4<=x.length);
  let pc=0, operations=0;
  while(pc<words){
    const opcode=x[offset+pc*4]; assert.ok(opcodeDescriptor(opcode));
    pc+=instructionWidth(opcode);operations++;
  }
  assert.equal(pc,words);
  rows.push({case:'nasty'+name.split('--')[0],detail:db,words,limit,offset,operations,aux_words:words-operations});
}
console.log(JSON.stringify(rows,null,2));
