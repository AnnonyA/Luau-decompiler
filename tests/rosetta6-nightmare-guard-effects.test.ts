import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedInnerPretests} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,compile,decode,Opcode,proto,sourceOf,strings} from "./helpers.ts";

function assembler(){
  const code:number[]=[], labels=new Map<string,number>();
  const patches:Array<[number,Opcode,number,string]>=[];
  const put=(...words:number[])=>code.push(...words);
  const mark=(key:string)=>labels.set(key,code.length);
  const go=(op:Opcode,reg:number,key:string,aux?:number)=>{
    patches.push([code.length,op,reg,key]); put(0);
    if(aux!==undefined)put(aux);
  };
  const finish=()=>{
    for(const [pc,op,reg,key] of patches)code[pc]=ad(op,reg,labels.get(key)!-pc-1);
    return code;
  };
  return {labels,put,mark,go,finish};
}

function triplicated(different=false) {
  const {labels,put,mark,go,finish}=assembler();
  put(ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,6,0),ad(Opcode.LOADN,2,1));
  go(Opcode.FORNPREP,3,"done");
  mark("select");
  go(Opcode.JUMPIFNOT,0,"second");
  for (const lane of ["first","second","loop"]) {
    mark(lane);
    go(Opcode.JUMPIFNOTLE,2,"step",1);
    put(abc(Opcode.MOVE,7,lane==="loop"&&different?1:0,0));
    go(Opcode.JUMPIFNOT,7,"false");
    go(Opcode.JUMP,0,"true");
  }
  mark("true");
  put(ad(Opcode.LOADN,8,2),abc(Opcode.ADD,6,6,8));
  go(Opcode.JUMP,0,"advance");
  mark("false");
  put(ad(Opcode.LOADN,8,1),abc(Opcode.ADD,6,6,8));
  mark("advance");
  put(ad(Opcode.LOADN,8,1),abc(Opcode.ADD,2,2,8));
  go(Opcode.JUMP,0,"loop");
  mark("step");
  go(Opcode.FORNLOOP,3,"select");
  mark("done");
  put(abc(Opcode.LOADNIL,7,0,0),abc(Opcode.RETURN,6,3,0));
  return {labels,p:proto({numParams:2,maxStackSize:9,instructions:finish()})};
}

function runBoth(input: ReturnType<typeof proto>, want:string, rebuilt?:ReturnType<typeof proto>) {
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-guard-effects-"));
  try{
    const native=join(dir,"input.luauc"), output=join(dir,rebuilt?"normalized.luauc":"output.luau");
    writeFileSync(native,compile(input));
    writeFileSync(output,rebuilt?compile(rebuilt):sourceOf(input));
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    expect(run(native)).toBe(want);
    expect(run(output)).toBe(want);
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it("joins the first pretests to the third copy actually revisited by the body",()=>{
  const {p,labels}=triplicated();
  const input=decode(p).module.prototypes[0]!;
  const normalized=shareCopiedInnerPretests(input);
  expect(normalized.instructions.find(i=>i.pc===labels.get("select")))
    .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("loop")});
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const n of [0,1,4])for(const flag of [0,1]){
    root.push(abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),
      abc(Opcode.LOADB,3,flag,0),ad(Opcode.LOADN,4,n),abc(Opcode.CALL,2,3,3),abc(Opcode.CALL,1,3,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:5,children:[p],constants:strings("print"),instructions:root});
  runBoth(main,"0\tnil\n0\tnil\n1\tnil\n2\tnil\n4\tnil\n8\tnil\n",
    {...main,children:[{...p,instructions:[...normalized.code]}]});
});

it("leaves the first entrances alone if the recurring guard moves a different value",()=>{
  const input=decode(triplicated(true).p).module.prototypes[0]!;
  expect(shareCopiedInnerPretests(input)).toBe(input);
});

function guardedCalls(keepResult:boolean) {
  const {put,mark,go,finish}=assembler();
  put(abc(Opcode.PREPVARARGS,2,0,0));
  go(Opcode.JUMPIFNOT,0,"alternate");
  for(const first of [true,false]){
    if(!first)mark("alternate");
    put(abc(Opcode.MOVE,3,1,0),abc(Opcode.GETVARARGS,4,0,0),abc(Opcode.CALL,3,0,2));
    if(keepResult)put(abc(Opcode.MOVE,2,3,0));
    else put(ad(Opcode.LOADN,2,first?17:23));
    if(first)go(Opcode.JUMP,0,"join");
  }
  mark("join");
  put(abc(Opcode.RETURN,2,2,0));
  const child=proto({numParams:2,maxStackSize:7,isVararg:true,instructions:finish()});
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const flag of [0,1]){
    root.push(abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),abc(Opcode.LOADB,3,flag,0),
      abc(Opcode.MOVE,4,1,0),ad(Opcode.LOADN,5,29),abc(Opcode.LOADNIL,6,0,0),
      abc(Opcode.CALL,2,5,2),abc(Opcode.CALL,1,2,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  return proto({maxStackSize:7,children:[child],constants:strings("print"),instructions:root});
}

it.each([false,true])("executes the open-argument effect in the chosen arm (selected result: %s)",keep=>{
  const root=guardedCalls(keep);
  const emitted=sourceOf(root);
  expect(emitted).toMatch(/\w+\(\.\.\.\)/);
  runBoth(root,keep?"29\tnil\nnil\n29\tnil\nnil\n":"29\tnil\n23\n29\tnil\n17\n");
});

function incrementBeforeTest(different=false) {
  const {labels,put,mark,go,finish}=assembler();
  put(ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,7,0));
  go(Opcode.FORNPREP,4,"done");
  go(Opcode.JUMPIF,3,"second"); // Bypasses the first selector.
  mark("select");
  go(Opcode.JUMPIFNOT,0,"second");
  for(const lane of ["first","second","repeat"]){
    if(lane==="repeat"){
      mark("advance");
      put(ad(Opcode.LOADN,10,1),abc(Opcode.ADD,2,2,10));
    }
    mark(lane);
    go(Opcode.JUMPIFNOTLE,2,"step",1);
    put(abc(Opcode.MOVE,8,0,0),abc(Opcode.MOVE,9,lane==="repeat"&&different?1:2,0));
    if(lane!=="repeat")go(Opcode.JUMP,0,"body");
  }
  mark("body");
  put(abc(Opcode.ADD,7,7,9));
  go(Opcode.JUMP,0,"advance");
  mark("step");
  go(Opcode.FORNLOOP,4,"select");
  mark("done");
  put(abc(Opcode.RETURN,7,2,0));
  return {labels,p:proto({maxStackSize:11,numParams:4,instructions:finish()})};
}

it.each([false,true])("redirects all exact first comparisons without incrementing early (different copy: %s)",different=>{
  const {p,labels}=incrementBeforeTest(different);
  const input=decode(p).module.prototypes[0]!;
  const normalized=shareCopiedInnerPretests(input);
  if(different){
    expect(normalized).toBe(input);
    return;
  }
  for(const label of ["first","second"]){
    expect(normalized.instructions.find(i=>i.pc===labels.get(label)))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("repeat")});
  }
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const n of [0,1,4])for(const flag of [0,1]){
    root.push(abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),
      abc(Opcode.LOADB,3,0,0),ad(Opcode.LOADN,4,n),ad(Opcode.LOADN,5,0),
      abc(Opcode.LOADB,6,flag,0),abc(Opcode.CALL,2,5,2),abc(Opcode.CALL,1,2,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:7,children:[p],constants:strings("print"),instructions:root});
  runBoth(main,"0\n0\n1\n1\n10\n10\n",{...main,children:[{...p,instructions:[...normalized.code]}]});
});
