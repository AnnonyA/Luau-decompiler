import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,compile,Opcode,proto,sourceOf,strings} from "./helpers.ts";

function program(allocateAtJoin: boolean) {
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
  jump(Opcode.JUMPIFNOT,0,"false");
  for(const truth of [true,false]){
    if(!truth)mark("false");
    emit(abc(Opcode.GETGLOBAL,4,0,0),0,ad(Opcode.LOADK,5,truth?1:2),abc(Opcode.CALL,4,2,1));
    emit(abc(Opcode.GETGLOBAL,4,0,0),3,ad(Opcode.LOADK,5,4),abc(Opcode.GETVARARGS,6,0,0),abc(Opcode.CALL,4,0,2));
    if(truth)jump(Opcode.JUMP,0,"join");
  }
  mark("join");
  if(allocateAtJoin)emit(abc(Opcode.NEWTABLE,2,1,0),0);
  emit(abc(Opcode.SETTABLE,4,2,1),abc(Opcode.GETVARARGS,3,0,0),
    abc(Opcode.SETLIST,2,3,0),1,abc(Opcode.RETURN,2,2,0));
  for(const [at,op,reg,label] of patches)body[at]=ad(op,reg,labels.get(label)!-at-1);
  const child=proto({maxStackSize:8,numParams:2,isVararg:true,
    constants:strings("print","first","second","select","#"),instructions:body});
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
