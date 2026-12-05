import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {joinCopiedNumericCallBody} from '../src/decode/LoopEntryGuards.ts';
import {decompile} from '../src/decompile.ts';
import {abc,ad,compile,decode,Opcode,proto} from './helpers.ts';

const loop=(reg:number,separateExit=false)=>proto({numParams:4,maxStackSize:5,instructions:[
 ad(Opcode.LOADN,4,0),
 ad(Opcode.FORNPREP,0,separateExit?6:5), // -> 7 or 8, the exhausted path
 ad(Opcode.JUMPIF,reg,2), // -> 5, the actual stepped body
 abc(Opcode.SUB,4,4,2), ad(Opcode.JUMP,0,1),
 abc(Opcode.ADD,4,4,2), ad(Opcode.FORNLOOP,0,-2),
 abc(Opcode.RETURN,4,2),
 ...(separateExit?[abc(Opcode.RETURN,4,2)]:[]),
]});

it.each([2,3])('removes the first truth test only for the prepared index slot (%s)',reg=>{
 const input=decode(loop(reg)).module.prototypes[0]!;
 const fixed=joinCopiedNumericCallBody(input,true);
 if(reg===2) {
  expect(fixed.instructions[2]).toMatchObject({opcode:Opcode.JUMP,jumpTarget:5});
  expect(fixed.instructions[1]).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:7});
 }else expect(fixed).toBe(input);
});

it('keeps different empty-loop and exhausted-step edges intact',()=>{
 const input=decode(loop(2,true)).module.prototypes[0]!;
 const fixed=joinCopiedNumericCallBody(input,true);
 expect(fixed.instructions[2]).toMatchObject({opcode:Opcode.JUMP,jumpTarget:5});
 expect(fixed.instructions[1]).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:8});
 expect(fixed.instructions[6]).toMatchObject({opcode:Opcode.FORNLOOP,jumpTarget:5});
 expect(fixed.instructions[7]).toMatchObject({opcode:Opcode.RETURN});
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves iteration, exhaustion and descending steps',()=>{
 const out=decompile(compile(proto({children:[loop(2)],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]})),
  {opcodeEncoding:'official'});
 if(!out.ok)throw Error(out.error);
 const dir=mkdtempSync(join(tmpdir(),'luvex-numeric-prep-truth-'));
 try{
  const file=join(dir,'run.luau');
  writeFileSync(file,`local run=(function()\n${out.source}\nend)()
print(run(2,1,1,false),run(2,1,0,false),run(1,1,2,false),run(1,-1,4,false))
`);
  expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:'utf8'}).trim()).toBe('3\t3\t0\t10');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

const nested=(overwrite:boolean)=>proto({numParams:5,maxStackSize:8,instructions:[
  ad(Opcode.LOADN,7,0),ad(Opcode.FORNPREP,0,11), // outer empty -> 13
  ad(Opcode.LOADN,5,1),abc(Opcode.MOVE,6,0),
  overwrite?abc(Opcode.LOADNIL,0,0):abc(Opcode.NOP,0,0),
  ad(Opcode.FORNPREP,3,5), // inner empty -> 11
  ad(Opcode.JUMPIF,0,2), // numeric outer limit -> 9
  abc(Opcode.SUB,7,7,5),ad(Opcode.JUMP,0,1),
  abc(Opcode.ADD,7,7,5),ad(Opcode.FORNLOOP,3,-2), // -> 9
  overwrite?abc(Opcode.MOVE,0,6):abc(Opcode.NOP,0,0),ad(Opcode.FORNLOOP,0,-11), // -> 2
  abc(Opcode.RETURN,7,2),
]});

it.each([false,true])("requires an inherited numeric tag on every path to the inner prep (%s)",overwrite=>{
 const p=decode(nested(overwrite)).module.prototypes[0]!;
 const fixed=joinCopiedNumericCallBody(p,true);
 if(overwrite){expect(fixed).toBe(p);return;}
 expect(fixed.instructions.find(i=>i.pc===6)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
 expect(fixed.instructions.find(i=>i.pc===1)).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:13});
 expect(fixed.instructions.find(i=>i.pc===5)).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:11});
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("retains the inner loop when an unchanged outer number selects its first entry",()=>{
 const out=decompile(compile(proto({children:[nested(false)],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]})),
  {opcodeEncoding:"official"});
 if(!out.ok)throw Error(out.error);
 const dir=mkdtempSync(join(tmpdir(),"luvex-nested-numeric-prep-"));
 try{
  const file=join(dir,"run.luau");
  writeFileSync(file,`local run=(function()\n${out.source}\nend)()\nprint(run(2,1,1,3,1),run(1,1,2,3,1),run(2,1,1,0,1))\n`);
  expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:10000}).trim()).toBe("12\t0\t0");
 }finally{rmSync(dir,{recursive:true,force:true});}
});

const lookupPacket=(kind:"equal"|"field"|"live-scratch"|"guard")=>proto({
  numParams:7,maxStackSize:9,instructions:[
    ad(Opcode.FORNPREP,0,12),                           // -> 13
    ad(Opcode.JUMPIFNOT,2,7),                           // -> 9
    abc(Opcode.MOVE,7,kind==="guard"?5:0),
    ad(Opcode.JUMPIFNOT,7,2),                           // -> 6
    abc(Opcode.GETTABLEN,8,3,0),
    abc(Opcode.MOVE,4,8),
    ad(Opcode.JUMPIFNOT,7,1),                           // -> 8
    ad(Opcode.JUMP,0,2),                                // -> 10
    ad(Opcode.JUMP,0,1),                                // -> 10
    abc(Opcode.GETTABLEN,4,3,kind==="field"?1:0),
    abc(Opcode.ADD,6,6,kind==="live-scratch"?8:4),
    ad(Opcode.FORNLOOP,0,-3),                           // -> 9
    abc(Opcode.RETURN,6,2),
    abc(Opcode.RETURN,6,2),
  ],
});

it.each(["equal","field","live-scratch","guard"] as const)(
  "joins the peeled lookup lane only when operands and live values agree (%s)",kind=>{
    const p=decode(lookupPacket(kind)).module.prototypes[0]!;
    const fixed=joinCopiedNumericCallBody(p,true);
    if(kind!=="equal"){expect(fixed).toBe(p);return;}
    expect(fixed.instructions[1]).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
    expect(fixed.instructions[0]).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:13});
    expect(fixed.instructions[11]).toMatchObject({opcode:Opcode.FORNLOOP,jumpTarget:9});
  },
);
