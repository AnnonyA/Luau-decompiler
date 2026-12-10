import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const roots=process.argv.slice(2);
assert.equal(roots.length,2);
const create=roots.map(root => {
  const s=readFileSync(root+"/dist/reconstruct/Reconstructor.js","utf8");
  const a=s.indexOf("\n    definitionUseInfo(register, fromPc)");
  const b=s.indexOf("\n    scanRegisterUse(",a);
  assert(a>0&&b>a);
  const i=s.indexOf("\n    indexDefinitionReads(register, byBlock)");
  return Function("return class {"+(i>=0?s.slice(i,a):"")+s.slice(a,b)+"}")();
});
const fixture=(K, blocks) => Object.assign(new K(), {
  ir:{cfg:{blocks, blockOfPc:new Map(blocks.map(b=>[b.id*8+2,b.id]))}},
  definitionUses:new Map(), blockRegisterUses:new Map(), definitionVisitEpoch:0,
  definitionWalkWork:new Map([[1,blocks.length*2]]), definitionReadWitnesses:new Map(),
  definitionWitnessBudget:300000,
  scanRegisterUse(r,insns,start) {
    let count=0;
    for(const v of insns) {
      if(v.pc<start)continue;
      count+=v.n;
      if(v.write)return {count,firstWrite:v.pc};
    }
    return {count,firstWrite:Infinity};
  }
});
let seed=14496343;
const rand=mod => ((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%mod;
let n=0;
for(let g=0;g<1200;g++) {
  const sz=g%2?128:137;
  const span=[1,4,12,sz][g%4];
  const blocks=Array.from({length:sz},(_,id)=>({
    id, predecessors:[], successors:[], unreachable:rand(12)===0,
    instructions:[0,2,3,4].map(d=>({pc:id*8+d,n:rand(5)<2?rand(4):0,write:rand(7)<2}))
  }));
  for(const b of blocks) for(let i=rand(4);i>0;i--){
    const offset=g%3===0?rand(span)+1:rand(span*2+1)-span;
    const dst=(b.id+offset+sz)%sz;
    if(b.successors.includes(dst))continue;
    b.successors.push(dst);blocks[dst].predecessors.push(b.id);
  }
  const [base,idx]=create.map(K=>fixture(K,blocks));
  for(const b of blocks){
    const a=base.definitionUseInfo(1,b.id*8+2), h=idx.definitionUseInfo(1,b.id*8+2);
    assert.deepEqual({count:Math.min(h.count,2),outsideBlock:h.outsideBlock},
      {count:Math.min(a.count,2),outsideBlock:a.outsideBlock},`graph=${g} block=${b.id}`);
    n++;
  }
  assert(idx.definitionReadWitnesses.has(1));
}
console.log(n+" exact count-class/outside comparisons; 1200 graphs");
