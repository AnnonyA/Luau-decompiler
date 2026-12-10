import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const s=readFileSync(process.argv[2]+"/dist/reconstruct/Reconstructor.js","utf8");
const a=s.indexOf("\n    restorePhiNames(saved)");
const z=s.indexOf("\n    restoreValueIf(",a);
assert(a>0&&z>a);
const Candidate=Function("return class {"+s.slice(a,z)+"}")();
let seed=73849;
const rand=mod => ((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%mod;
let n=0;
for(const canonical of [true,false])for(let t=0;t<2000;t++){
  const fam=new Map(), cells=[];
  for(let i=0;i<20;i++){
    const keys=new Set(Array.from({length:rand(5)+1},(_,j)=>i+":"+j));
    cells.push([...keys]);
    if(keys.size>1||rand(2))for(const k of keys)fam.set(k,keys);
  }
  const snap=new Map();
  for(let j=0;j<100;j++){
    const group=cells[rand(cells.length)], value="name"+rand(13);
    if(canonical)for(const key of group)snap.set(key,value);
    else snap.set(group[rand(group.length)],value);
  }
  const expected=new Map();
  for(const [k,v]of snap)for(const member of fam.get(k)??[k])expected.set(member,v);
  const c=Object.assign(new Candidate(),{
    phiNames:new Map([["unsaved","must disappear"]]),phiFamilies:fam,phiFamilyWritesAreComplete:canonical
  });
  c.restorePhiNames(snap);
  assert.deepEqual([...c.phiNames],[...expected]);
  assert.notEqual(c.phiNames,snap);
  n++;
}
console.log(n+" snapshots: names and iteration order match");
