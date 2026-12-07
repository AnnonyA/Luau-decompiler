import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareCopiedCapturedRepeat } from "../src/decode/ShareCopiedCapturedRepeat.js";
import { abc, ad, CaptureType, compile, decode, Opcode, proto, sourceOf, strings } from "./helpers.ts";

function builder(different=false, distinctExit=false, seed=250) {
  const code:number[]=[];
  const labels=new Map<string,number>();
  const fixups:Array<[number,Opcode,number,string]>=[];
  const emit=(...words:number[])=>code.push(...words);
  const mark=(name:string)=>labels.set(name,code.length);
  const jump=(op:Opcode,a:number,label:string,aux?:number)=>{
    fixups.push([code.length,op,a,label]); emit(0);
    if(aux!==undefined)emit(aux);
  };
  const body=(modulus:number)=>{
    emit(abc(Opcode.MULK,2,1,2),abc(Opcode.MODK,3,2,modulus),
      abc(Opcode.SETUPVAL,3,0),abc(Opcode.GETUPVAL,3,0));
  };
  jump(Opcode.JUMPIF,0,"hot-entry");
  emit(abc(Opcode.GETUPVAL,1,0));
  body(different?3:0);
  jump(Opcode.JUMPXEQKN,3,distinctExit?"other-exit":"return",0x80000001);
  mark("retry");
  emit(abc(Opcode.GETUPVAL,1,0));
  mark("hot");
  body(0);
  jump(Opcode.JUMPXEQKN,3,"return",0x80000001);
  jump(Opcode.JUMP,0,"retry");
  mark("hot-entry");
  emit(abc(Opcode.GETUPVAL,1,0));
  jump(Opcode.JUMP,0,"hot");
  mark("other-exit");
  emit(ad(Opcode.LOADN,3,17));
  mark("return");
  emit(abc(Opcode.RETURN,3,2));
  for (const [pc,op,a,dest] of fixups)code[pc]=ad(op,a,labels.get(dest)!-pc-1);
  const child=proto({numParams:1,numUpvalues:1,maxStackSize:5,
    constants:[257,1,110,256].map(value=>({kind:"number",value})),instructions:code});
  const instructions:number[]=[];
  for (const flag of [0,1])instructions.push(
    ad(Opcode.LOADN,0,seed),ad(Opcode.NEWCLOSURE,1,0),abc(Opcode.CAPTURE,CaptureType.REF,0),
    abc(Opcode.GETGLOBAL,2),0,abc(Opcode.MOVE,3,1),abc(Opcode.LOADB,4,flag),
    abc(Opcode.CALL,3,2,2),abc(Opcode.CALL,2,2,1),abc(Opcode.CLOSEUPVALS,0));
  instructions.push(abc(Opcode.RETURN,0,1));
  return proto({constants:strings("print"),children:[child],instructions});
}

function expectNative(program:ReturnType<typeof proto>, want:string) {
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-copied-captured-repeat-"));
  try {
    const before=join(dir,"input.luauc"), after=join(dir,"output.luau");
    writeFileSync(before,compile(program)); writeFileSync(after,sourceOf(program));
    for(const name of [before,after])expect(execFileSync(vm,[name],{encoding:"utf8",timeout:5000})).toBe(want);
  } finally {rmSync(dir,{recursive:true,force:true});}
}

it("shares copied updates with the same captured state, retry and exit",()=>{
  const root=builder(), input=decode(root).module.prototypes[0]!;
  const guard=input.instructions.find(i=>i.opcode===Opcode.JUMPIF)!;
  expect(shareCopiedCapturedRepeat(input).instructions.find(i=>i.pc===guard.pc)?.opcode).toBe(Opcode.JUMP);
  expectNative(root,"110\n110\n");
});

it("keeps a distinct modulus and its observable cold-path result",()=>{
  const root=builder(true,false,249), input=decode(root).module.prototypes[0]!;
  expect(shareCopiedCapturedRepeat(input)).toBe(input);
  expectNative(root,"254\n148\n");
});

it("does not merge identical arithmetic with different exits",()=>{
  const root=builder(false,true,249), input=decode(root).module.prototypes[0]!;
  expect(shareCopiedCapturedRepeat(input)).toBe(input);
  expectNative(root,"17\n148\n");
});
