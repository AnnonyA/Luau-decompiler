import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {shareCopiedInnerPretests} from "../src/decode/NormalizeControlFlow.ts";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.ts";
import {abc, ad, compile, decode, Opcode, proto, sourceOf, strings} from "./helpers.ts";

function sample(differentMove=false) {
  const instructions:number[]=[], labels=new Map<string,number>();
  const jumps:Array<[number,Opcode,number,string]>=[];
  const mark=(label:string)=>{labels.set(label,instructions.length);};
  const put=(...words:number[])=>instructions.push(...words);
  function jump(op:Opcode, a:number, label:string, aux?:number) {
    jumps.push([instructions.length,op,a,label]); put(0);
    if (aux!==undefined) put(aux);
  }
  put(ad(Opcode.LOADN,5,0), ad(Opcode.LOADN,6,1), ad(Opcode.LOADN,7,1), ad(Opcode.LOADN,8,1));
  jump(Opcode.FORNPREP,6,"done");
  mark("outer");
  jump(Opcode.JUMPIF,0,"repeated");
  for (const repeated of [false,true]) {
    mark(repeated?"repeated":"first");
    jump(Opcode.JUMPIFNOTLE,1,"step",2);
    put(abc(Opcode.SUB,3,2,1));
    put(abc(Opcode.MOVE,4,repeated&&differentMove?1:0,0));
    jump(Opcode.JUMPIFNOT,4,"add");
    jump(Opcode.JUMP,0,"advance");
  }
  mark("add");
  put(abc(Opcode.ADD,5,5,3));
  mark("advance");
  put(ad(Opcode.LOADN,9,1),abc(Opcode.ADD,1,1,9));
  jump(Opcode.JUMP,0,"repeated");
  mark("step");
  jump(Opcode.FORNLOOP,6,"outer");
  mark("done");
  put(abc(Opcode.LOADNIL,6,0,0),abc(Opcode.RETURN,5,3,0));
  for (const [pc,op,a,label] of jumps) instructions[pc]=ad(op,a,labels.get(label)!-pc-1);
  return {child:proto({numParams:3,maxStackSize:10,instructions}),labels};
}

it("shares equivalent inner entry copies without replaying the first arm",()=>{
  const {child,labels}=sample();
  const input=decode(child).module.prototypes[0]!;
  const linked=shareCopiedInnerPretests(input);
  expect(linked).not.toBe(input);
  expect(linked.instructions.find(i=>i.pc===labels.get("outer")))
    .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("repeated")});
  expect(linked.instructions.find(i=>i.pc===labels.get("step")))
    .toMatchObject({opcode:Opcode.FORNLOOP,jumpTarget:labels.get("outer")});
});

it("does not merge pretests with different register effects",()=>{
  const input=decode(sample(true).child).module.prototypes[0]!;
  expect(shareCopiedInnerPretests(input)).toBe(input);
});

it("matches native zero, one and several trips and retains the trailing nil",()=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const top=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const n of [0,1,4]) for(const flag of [0,1]){
    top.push(abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),
      abc(Opcode.LOADB,3,flag,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,n),
      abc(Opcode.CALL,2,4,3),abc(Opcode.CALL,1,3,1));
  }
  top.push(abc(Opcode.RETURN,0,1,0));
  const root=proto({maxStackSize:6,children:[sample().child],constants:strings("print"),instructions:top});
  const d=mkdtempSync(join(tmpdir(),"luvex-inner-pretests-"));
  try {
    const bytes=join(d,"native.luauc"), lua=join(d,"rebuilt.luau");
    writeFileSync(bytes,compile(root));
    writeFileSync(lua,sourceOf(root));
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    const want=run(bytes);
    expect(want).toBe("0\tnil\n0\tnil\n0\tnil\n0\tnil\n6\tnil\n0\tnil\n");
    expect(run(lua)).toBe(want);
  } finally {rmSync(d,{force:true,recursive:true});}
});

const copiedNumericExit=(different=false)=>proto({numParams:2,maxStackSize:9,instructions:[
  abc(Opcode.MOVE,3,1,0), ad(Opcode.LOADN,5,1), ad(Opcode.LOADN,4,1),
  ad(Opcode.FORNPREP,3,10),                // 3 -> 14, zero trips
  abc(Opcode.NOP,0,0,0),
  abc(Opcode.GETTABLE,7,0,5),               // 5: first trip lookup
  ad(Opcode.JUMP,0,2),                     // 6 -> 9
  abc(Opcode.GETTABLE,7,0,5),               // 7: repeated lookup, same operands
  ad(Opcode.JUMP,0,0),                     // 8 -> 9
  abc(Opcode.MOVE,8,7,0),
  ad(Opcode.FORNLOOP,3,-4),                // 10 -> 7
  ad(Opcode.LOADN,7,23),                   // 11: exhaustion
  ad(Opcode.JUMP,0,3),                     // 12 -> 16
  abc(Opcode.NOP,0,0,0),
  ad(Opcode.LOADN,7,different?24:23),       // 14: zero trips
  ad(Opcode.JUMP,0,0),                     // 15 -> 16
  abc(Opcode.LOADNIL,8,0,0), abc(Opcode.RETURN,7,3,0),
]});

it("unifies copied numeric exits only after matching the first lookup and exit packet",()=>{
  const input=decode(copiedNumericExit()).module.prototypes[0]!;
  const shared=shareNumericFirstEntryPackets(input);
  expect(shared).not.toBe(input);
  expect(shared.instructions.find(i=>i.pc===3)).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:11});
  expect(shared.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:7});
  const distinct=decode(copiedNumericExit(true)).module.prototypes[0]!;
  expect(shareNumericFirstEntryPackets(distinct)).toBe(distinct);
});
