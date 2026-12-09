import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,compile,Opcode,proto,sourceOf,strings} from "./helpers.ts";

function program(allocateAtJoin: boolean, inArms=false, fixed=false, extra?:{diamonds:number; observe?:boolean}) {
  const body:number[]=[], labels=new Map<string,number>();
  const patches:Array<[number,Opcode,number,string]>=[];
  const emit=(...code:number[])=>body.push(...code);
  const mark=(name:string)=>labels.set(name,body.length);
  const jump=(op:Opcode,reg:number,label:string)=>{
    patches.push([body.length,op,reg,label]);
    emit(0);
  };
  emit(abc(Opcode.PREPVARARGS,2,0,0));
  if(!allocateAtJoin)emit(abc(Opcode.NEWTABLE,2,1,0),0);
  const fill=()=>emit(abc(Opcode.SETTABLE,4,2,1),abc(Opcode.GETVARARGS,3,fixed?3:0,0),
    abc(Opcode.SETLIST,2,3,fixed?3:0),1);
  // Each branch has a real effect, so these diamonds cannot be removed
  // to manufacture a short test of the mixed constructor.
  for(let k=0;k<(extra?.diamonds??0);k++){
    jump(Opcode.JUMPIFNOT,0,`else${k}`);
    emit(abc(Opcode.GETGLOBAL,4,0,0),0,ad(Opcode.LOADN,5,101+k),abc(Opcode.CALL,4,2,1));
    jump(Opcode.JUMP,0,`exit${k}`);
    mark(`else${k}`);
    emit(abc(Opcode.GETGLOBAL,4,0,0),0,ad(Opcode.LOADN,5,201+k),abc(Opcode.CALL,4,2,1));
    mark(`exit${k}`);
  }
  if(extra?.observe){
    // A call can observe the very same table before the fill. The proof
    // may not rewrite this into a fresh private mixed constructor.
    emit(abc(Opcode.GETGLOBAL,4,0,0),5,abc(Opcode.MOVE,5,2,0),abc(Opcode.CALL,4,2,1));
  }
  const count=()=>emit(abc(Opcode.GETGLOBAL,4,0,0),3,ad(Opcode.LOADK,5,4),abc(Opcode.GETVARARGS,6,0,0),abc(Opcode.CALL,4,0,2));
  jump(Opcode.JUMPIFNOT,0,"false");
  for(const truth of [true,false]){
    if(!truth)mark("false");
    emit(abc(Opcode.GETGLOBAL,4,0,0),0,ad(Opcode.LOADK,5,truth?1:2),abc(Opcode.CALL,4,2,1));
    if(!extra)count();
    if(inArms)fill();
    if(truth)jump(Opcode.JUMP,0,"join");
  }
  mark("join");
  if(allocateAtJoin)emit(abc(Opcode.NEWTABLE,2,1,0),0);
  if(extra)count();
  if(!inArms)fill();
  emit(abc(Opcode.RETURN,2,2,0));
  for(const [at,op,reg,label] of patches)body[at]=ad(op,reg,labels.get(label)!-at-1);
  const child=proto({maxStackSize:8,numParams:2,isVararg:true,
    constants:strings("print","first","second","select","#","next"),instructions:body});
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const flag of [0,1]){
    root.push(abc(Opcode.MOVE,1,0,0),abc(Opcode.LOADB,2,flag,0),ad(Opcode.LOADK,3,1),
      ad(Opcode.LOADN,4,17),abc(Opcode.LOADNIL,5,0,0),abc(Opcode.CALL,1,5,2),
      abc(Opcode.GETGLOBAL,2,0,0),0,
      abc(Opcode.GETTABLEKS,3,1,0),1,abc(Opcode.GETTABLEN,4,1,0),abc(Opcode.GETTABLEN,5,1,1),
      abc(Opcode.CALL,2,4,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  return proto({maxStackSize:6,children:[child],constants:strings("print","n"),instructions:root});
}

it.each([false,true])("keeps the keyed count and open tail when allocation is at join: %s",atJoin=>{
  const input=program(atJoin);
  const emitted=sourceOf(input);
  expect(emitted).toMatch(/return\s*\{\s*\[[^\]]+\]\s*=.*?,\s*\.\.\.,?\s*\}/s);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-vararg-record-"));
  try{
    const native=join(dir,"input.luauc"),output=join(dir,"output.luau");
    writeFileSync(native,compile(input));
    writeFileSync(output,emitted);
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    const original=run(native);
    expect(original).toBe("second\n2\t17\tnil\nfirst\n2\t17\tnil\n");
    expect(run(output)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

function arrayProgram(fixed:boolean, truthCopy=false) {
  const instructions:number[]=[], labels=new Map<string,number>();
  const jumps:Array<[number,Opcode,number,string]>=[];
  const emit=(...code:number[])=>instructions.push(...code);
  const mark=(name:string)=>labels.set(name,instructions.length);
  const jump=(op:Opcode,reg:number,label:string)=>{
    jumps.push([instructions.length,op,reg,label]); emit(0);
  };
  // The initial scratch guard is distinct from the two arms that fill the array.
  emit(abc(Opcode.NEWTABLE,3,0,0),0);
  if(truthCopy){
    emit(abc(Opcode.MOVE,8,3,0));
    jump(Opcode.JUMPIFNOT,8,"detour");
  }
  jump(Opcode.JUMPIFNOT,0,truthCopy?"detour":"select-arm");
  emit(abc(Opcode.MOVE,8,1,0));
  mark("select-arm");
  jump(Opcode.JUMPIFNOT,0,"second");
  for(const first of [true,false]){
    if(!first){
      if(truthCopy){
        mark("detour");
        jump(Opcode.JUMP,0,"select-arm");
      }
      mark("second");
    }
    emit(abc(Opcode.MOVE,4,2,0),ad(Opcode.LOADN,5,first?17:23),abc(Opcode.CALL,4,2,fixed?4:0),
      abc(Opcode.SETLIST,3,4,fixed?4:0),1);
    if(first)jump(Opcode.JUMP,0,"read");
  }
  mark("read");
  jump(Opcode.JUMPIFNOT,1,"same-table");
  emit(abc(Opcode.MOVE,8,3,0));
  jump(Opcode.JUMP,0,"use");
  mark("same-table");
  emit(abc(Opcode.MOVE,8,3,0));
  mark("use");
  emit(abc(Opcode.GETTABLEN,4,8,0),abc(Opcode.GETTABLEN,5,8,1),abc(Opcode.GETTABLEN,6,8,2),abc(Opcode.RETURN,4,4,0));
  for(const [at,op,reg,label] of jumps)instructions[at]=ad(op,reg,labels.get(label)!-at-1);
  const fill=proto({maxStackSize:9,numParams:3,instructions});
  const callback=proto({maxStackSize:4,numParams:1,constants:strings("print"),instructions:[
    abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),abc(Opcode.CALL,1,2,1),
    abc(Opcode.LOADNIL,1,0,0),ad(Opcode.LOADN,2,29),abc(Opcode.RETURN,0,4,0),
  ]});
  const root=[ad(Opcode.NEWCLOSURE,0,0),ad(Opcode.NEWCLOSURE,1,1)];
  for(const f of [0,1])for(const g of [0,1]){
    root.push(abc(Opcode.GETGLOBAL,2,0,0),0,abc(Opcode.MOVE,3,0,0),abc(Opcode.LOADB,4,f,0),
      abc(Opcode.LOADB,5,g,0),abc(Opcode.MOVE,6,1,0),abc(Opcode.CALL,3,4,4),abc(Opcode.CALL,2,4,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  return proto({maxStackSize:7,children:[fill,callback],constants:strings("print"),instructions:root});
}

it.each([
  {fixed:false,truthCopy:false},
  {fixed:true,truthCopy:false},
  {fixed:false,truthCopy:true},
  {fixed:true,truthCopy:true},
])("preserves the array across guards (fixed tail: $fixed, truth copy: $truthCopy)",({fixed,truthCopy})=>{
  const input=arrayProgram(fixed,truthCopy);
  const emitted=sourceOf(input);
  if(!fixed){
    const owner=/\blocal (\w+)\s*=\s*\{\}/.exec(emitted)?.[1];
    expect(owner).toBeDefined();
    expect(emitted).toMatch(new RegExp(`\\n\\s*${owner}\\s*=\\s*(?:if\\b|\\{)`));
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-array-owner-"));
  try{
    const native=join(dir,"input.luauc"),output=join(dir,"output.luau");
    writeFileSync(native,compile(input));
    writeFileSync(output,emitted);
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    const original=run(native);
    expect(original).toBe("23\n23\tnil\t29\n23\n23\tnil\t29\n17\n17\tnil\t29\n17\n17\tnil\t29\n");
    expect(run(output)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});


function paired(input:ReturnType<typeof proto>, want:string){
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-paired-array-"));
  try{
    const native=join(dir,"input.luauc"),output=join(dir,"output.luau");
    writeFileSync(native,compile(input));
    writeFileSync(output,sourceOf(input));
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    expect(run(native)).toBe(want);
    expect(run(output)).toBe(want);
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it.each([false,true])("keeps a keyed record plus the complete varargs in both owning arms (fixed tail: %s)",fixed=>{
  const input=program(false,true,fixed);
  if(!fixed)expect(sourceOf(input)).toMatch(/\w+ = \{\s*\[[^\]]+\]\s*=.*?,\s*\.\.\.,?\s*\}/s);
  paired(input,"second\n2\t17\tnil\nfirst\n2\t17\tnil\n");
});

function prefixProgram(fixed:boolean){
  const fill=proto({numParams:2,maxStackSize:8,constants:strings("print"),instructions:[
    abc(Opcode.NEWTABLE,2,0,0),5,
    ad(Opcode.LOADN,3,5),abc(Opcode.LOADNIL,4,0,0),
    abc(Opcode.SETLIST,2,3,3),1,
    ad(Opcode.JUMPIFNOT,0,6),
    abc(Opcode.GETGLOBAL,5,0,0),0,ad(Opcode.LOADN,6,91),abc(Opcode.CALL,5,2,1),ad(Opcode.LOADN,7,17),ad(Opcode.JUMP,0,5),
    abc(Opcode.GETGLOBAL,5,0,0),0,ad(Opcode.LOADN,6,92),abc(Opcode.CALL,5,2,1),ad(Opcode.LOADN,7,23),
    abc(Opcode.MOVE,3,1,0),abc(Opcode.MOVE,4,7,0),abc(Opcode.CALL,3,2,fixed?4:0),
    abc(Opcode.SETLIST,2,3,fixed?4:0),3,
    abc(Opcode.GETTABLEN,3,2,0),abc(Opcode.GETTABLEN,4,2,1),abc(Opcode.GETTABLEN,5,2,2),
    abc(Opcode.GETTABLEN,6,2,3),abc(Opcode.GETTABLEN,7,2,4),abc(Opcode.RETURN,3,6,0),
  ]});
  const effect=proto({numParams:1,maxStackSize:4,constants:strings("print"),instructions:[
    abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),abc(Opcode.CALL,1,2,1),
    abc(Opcode.LOADNIL,1,0,0),ad(Opcode.LOADN,2,29),abc(Opcode.RETURN,0,4,0),
  ]});
  const root=[ad(Opcode.NEWCLOSURE,0,0),ad(Opcode.NEWCLOSURE,1,1)];
  for(const flag of [0,1])root.push(abc(Opcode.GETGLOBAL,2,0,0),0,
    abc(Opcode.MOVE,3,0,0),abc(Opcode.LOADB,4,flag,0),abc(Opcode.MOVE,5,1,0),
    abc(Opcode.CALL,3,3,6),abc(Opcode.CALL,2,6,1));
  root.push(abc(Opcode.RETURN,0,1,0));
  return proto({maxStackSize:8,children:[fill,effect],constants:strings("print"),instructions:root});
}

it.each([false,true])("keeps earlier fields and holes before a positive-index tail (fixed tail: %s)",fixed=>{
  const input=prefixProgram(fixed);
  if(!fixed)expect(sourceOf(input)).toMatch(/\{\s*\w+\[1\],\s*\w+\[2\],/);
  paired(input,"92\n23\n5\tnil\t23\tnil\t29\n91\n17\n5\tnil\t17\tnil\t29\n");
});


it("preserves the counted open varargs across several effectful diamonds",()=>{
  const input=program(false,false,false,{diamonds:5});
  paired(input,"201\n202\n203\n204\n205\nsecond\n2\t17\tnil\n101\n102\n103\n104\n105\nfirst\n2\t17\tnil\n");
  expect(sourceOf(input)).toMatch(/(?:\w+ =|return) \{\s*\[[^\]]+\]\s*=.*?,\s*\.\.\.,?\s*\}/s);
});

it("does not fold a table whose original allocation can be observed by a call",()=>{
  const input=program(false,false,false,{diamonds:5,observe:true});
  expect(sourceOf(input)).not.toMatch(/\{\s*\[[^\]]+\]\s*=.*?,\s*\.\.\.,?\s*\}/s);
  // Existing fixed-width mutation of the same observed table must still
  // keep the keyed entry and the execution order in both branches.
  paired(program(false,false,true,{diamonds:5,observe:true}),
    "201\n202\n203\n204\n205\nsecond\n2\t17\tnil\n101\n102\n103\n104\n105\nfirst\n2\t17\tnil\n");
});
