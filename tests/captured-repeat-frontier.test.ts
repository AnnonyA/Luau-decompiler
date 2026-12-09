import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareCapturedRepeatFrontier } from "../src/decode/ShareCapturedRepeatFrontier.js";
import { abc, ad, CaptureType, compile, decode, Opcode, proto, sourceOf, strings } from "./helpers.ts";

function retry(different=false, observe=false, materialized=false, wrongScratch=false) {
  const code:number[]=[];
  const labels=new Map<string,number>();
  const jumps:Array<[number,Opcode,number,string]>=[];
  const emit=(...words:number[])=>code.push(...words);
  const label=(name:string)=>labels.set(name,code.length);
  const jump=(op:Opcode,a:number,name:string,aux?:number)=>{
    jumps.push([code.length,op,a,name]); emit(0);
    if(aux!==undefined)emit(aux);
  };
  emit(ad(Opcode.LOADN,8,42)); // not the hot path's scratch factor
  jump(Opcode.JUMPIF,0,"hot");
  emit(abc(Opcode.GETUPVAL,2,0),ad(Opcode.LOADN,3,different?109:110),
    abc(Opcode.MUL,4,2,3),abc(Opcode.MODK,5,4,0));
  jump(Opcode.JUMP,0,"latch");
  label("hot");
  emit(abc(Opcode.GETUPVAL,2,0),abc(Opcode.MOVE,7,1));
  label("select");
  jump(Opcode.JUMPIFNOT,7,"load");
  emit(ad(Opcode.LOADN,8,110),abc(Opcode.MOVE,3,8));
  jump(Opcode.JUMP,0,"update");
  label("load"); emit(ad(Opcode.LOADN,3,110));
  label("update"); emit(abc(Opcode.MUL,4,2,3),abc(Opcode.MODK,5,4,0));
  label("latch");
  emit(abc(Opcode.SETUPVAL,5,0),abc(Opcode.GETUPVAL,6,0));
  if (materialized) {
    emit(ad(Opcode.LOADK,3,1));
    jump(Opcode.JUMPIFNOTEQ,6,"done",wrongScratch?2:3);
  } else jump(Opcode.JUMPXEQKN,6,"done",0x80000001);
  emit(abc(Opcode.GETUPVAL,2,0),abc(Opcode.MOVE,7,1));
  jump(Opcode.JUMP,0,"select");
  label("done");
  if(observe)emit(abc(Opcode.MOVE,7,8));
  emit(abc(Opcode.RETURN,6,observe?3:2));
  // Luau conditional offsets are relative to the header word, including
  // the comparison branches with a second AUX word.
  for(const [pc,op,a,name] of jumps)code[pc]=ad(op,a,labels.get(name)!-pc-1);
  return proto({numParams:2,maxStackSize:9,numUpvalues:1,
    constants:[{kind:"number",value:257},{kind:"number",value:1}],instructions:code});
}

function program(child:ReturnType<typeof proto>, seed=250) {
  const instructions:number[]=[];
  for(const flag of [0,1])instructions.push(
    ad(Opcode.LOADN,0,seed),ad(Opcode.NEWCLOSURE,1,0),abc(Opcode.CAPTURE,CaptureType.REF,0),
    abc(Opcode.GETGLOBAL,2),0,abc(Opcode.MOVE,3,1),abc(Opcode.LOADB,4,flag),abc(Opcode.LOADB,5,1),
    abc(Opcode.CALL,3,3,2),abc(Opcode.CALL,2,2,1),abc(Opcode.CLOSEUPVALS,0),
  );
  instructions.push(abc(Opcode.RETURN,0,1));
  return proto({children:[child],constants:strings("print"),instructions});
}

function expectNative(child:ReturnType<typeof proto>, want:string, seed=250) {
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-captured-repeat-"));
  try{
    const input=program(child,seed), original=join(dir,"input.luauc"), output=join(dir,"rebuilt.luau");
    writeFileSync(original,compile(input));
    writeFileSync(output,sourceOf(input));
    expect(execFileSync(vm,[original],{encoding:"utf8",timeout:5000})).toBe(want);
    expect(execFileSync(vm,[output],{encoding:"utf8",timeout:5000})).toBe(want);
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it("shares equivalent entry packets without dropping the update when a retry is required",()=>{
  const child=retry(), root=program(child);
  const input=decode(root).module.prototypes[0]!;
  const output=shareCapturedRepeatFrontier(input);
  const guard=input.instructions.find(i=>i.opcode===Opcode.JUMPIF)!;
  expect(output.instructions.find(i=>i.pc===guard.pc)?.opcode).toBe(Opcode.JUMP);
  expectNative(child,"110\n110\n");
});

it("does not replace a distinct arithmetic frontier",()=>{
  const child=retry(true), input=decode(program(child)).module.prototypes[0]!;
  expect(shareCapturedRepeatFrontier(input)).toBe(input);
  expectNative(child,"156\n148\n",249);
});

it("does not discard a scratch value still observable after the shared latch",()=>{
  const child=retry(false,true), input=decode(program(child)).module.prototypes[0]!;
  expect(shareCapturedRepeatFrontier(input)).toBe(input);
});


it("preserves a required retry with a separate numeric literal register",()=>{
  const child=retry(false,false,true), root=program(child);
  const input=decode(root).module.prototypes[0]!;
  const output=shareCapturedRepeatFrontier(input);
  const guard=input.instructions.find(i=>i.opcode===Opcode.JUMPIF)!;
  expect(output.instructions.find(i=>i.pc===guard.pc)?.opcode).toBe(Opcode.JUMP);
  expectNative(child,"110\n110\n");
});

it("keeps the frontier when the comparison reads a different scratch register",()=>{
  const child=retry(false,false,true,true), input=decode(program(child)).module.prototypes[0]!;
  expect(shareCapturedRepeatFrontier(input)).toBe(input);
});
