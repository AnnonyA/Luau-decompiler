import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.ts";
import {abc,ad,compile,decode,Opcode,proto,sourceOf,strings} from "./helpers.ts";

type Program=ReturnType<typeof proto>;
function assembler(){
  const code:number[]=[], labels=new Map<string,number>();
  const patches:Array<[number,Opcode,number,string]>=[];
  const put=(...words:number[])=>code.push(...words);
  const mark=(label:string)=>labels.set(label,code.length);
  const go=(op:Opcode,reg:number,label:string,aux?:number)=>{
    patches.push([code.length,op,reg,label]);put(0);
    if(aux!==undefined)put(aux);
  };
  const finish=()=>{
    for(const [pc,op,reg,label] of patches)code[pc]=ad(op,reg,labels.get(label)!-pc-1);
    return code;
  };
  return {labels,put,mark,go,finish};
}

function observe(input:Program, expected:string, normalized?:Program){
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-frontiers-"));
  try{
    const native=join(dir,"input.luauc"),out=join(dir,normalized?"normalized.luauc":"emitted.luau");
    writeFileSync(native,compile(input));
    writeFileSync(out,normalized?compile(normalized):sourceOf(input));
    const run=(path:string)=>execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    expect(run(native)).toBe(expected);
    expect(run(out)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
}

function copiedAccess(different=false){
  const {put,mark,go,finish,labels}=assembler();
  put(abc(Opcode.MOVE,5,2,0),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,7,1),ad(Opcode.LOADN,11,0));
  go(Opcode.FORNPREP,5,"end");
  mark("first");
  go(Opcode.JUMPIFNOT,3,"repeat");
  for(const first of [true,false]){
    if(!first)mark("repeat");
    put(abc(Opcode.GETTABLE,8,0,7),abc(Opcode.MOVE,9,first&&different?4:1,0),
      abc(Opcode.MOVE,10,8,0),abc(Opcode.CALL,9,2,2));
    if(first)go(Opcode.JUMP,0,"latch");
  }
  mark("latch");
  go(Opcode.FORNLOOP,5,"repeat");
  mark("end");
  put(abc(Opcode.RETURN,0,1,0));
  return {child:proto({numParams:5,maxStackSize:12,instructions:finish()}),labels};
}

it.each([false,true])("matches only copies of the same table lookup and callee (different callee: %s)",different=>{
  const {child,labels}=copiedAccess(different);
  const input=decode(child).module.prototypes[0]!;
  const normalized=shareNumericFirstEntryPackets(input);
  if(different)expect(normalized).toBe(input);
  else expect(normalized.instructions.find(i=>i.pc===labels.get("first")))
    .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("repeat")});
  const root=[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.NEWTABLE,1,0,0),2,
    ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,7),abc(Opcode.SETLIST,1,2,3),1];
  for(const count of [0,1,2])for(const flag of [0,1]){
    root.push(abc(Opcode.MOVE,2,0,0),abc(Opcode.MOVE,3,1,0),
      abc(Opcode.GETGLOBAL,4,0,0),0,ad(Opcode.LOADN,5,count),abc(Opcode.LOADB,6,flag,0),
      abc(Opcode.GETGLOBAL,7,0,0),1,abc(Opcode.CALL,2,6,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:8,children:[child],constants:strings("print","type"),instructions:root});
  observe(main,different?"3\n3\n7\n7\n":"3\n3\n3\n7\n3\n7\n",
    {...main,children:[{...child,instructions:[...normalized.code]}]});
});

function numericAdapter(guard:boolean){
  const {put,mark,go,finish}=assembler();
  put(abc(Opcode.MOVE,3,1,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1));
  go(Opcode.FORNPREP,3,"end");
  if(guard)go(Opcode.JUMPIFNOT,0,"body");
  mark("body");
  put(abc(Opcode.MOVE,6,2,0),abc(Opcode.MOVE,7,5,0),abc(Opcode.CALL,6,2,1));
  go(Opcode.FORNLOOP,3,"body");
  mark("end");
  put(abc(Opcode.RETURN,0,1,0));
  return proto({maxStackSize:8,numParams:3,instructions:finish()});
}

it.each([false,true])("emits all numeric trips when a same-destination truth adapter is present: %s",guard=>{
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const n of [0,1,3])for(const f of [0,1]){
    root.push(abc(Opcode.MOVE,1,0,0),abc(Opcode.LOADB,2,f,0),ad(Opcode.LOADN,3,n),
      abc(Opcode.GETGLOBAL,4,0,0),0,abc(Opcode.CALL,1,4,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:5,children:[numericAdapter(guard)],constants:strings("print"),instructions:root});
  expect(sourceOf(main)).toMatch(/\bfor\s+\w+\s*=/);
  observe(main,"1\n1\n1\n2\n3\n1\n2\n3\n");
});

function exitSuffix(hasWork:boolean){
  const {put,mark,go,finish}=assembler();
  mark("head");
  go(Opcode.JUMPIFNOT,0,"end");
  go(Opcode.JUMPIFNOT,1,"exit");
  put(abc(Opcode.LOADB,0,0,0));
  go(Opcode.JUMPBACK,0,"head");
  mark("exit");
  go(Opcode.JUMP,0,"suffix");
  mark("suffix");
  go(Opcode.JUMPIFNOT,2,"alternate");
  if(hasWork)put(abc(Opcode.MOVE,4,3,0),ad(Opcode.LOADN,5,17),abc(Opcode.CALL,4,2,1));
  go(Opcode.JUMP,0,"end");
  mark("alternate");
  if(hasWork)put(abc(Opcode.MOVE,4,3,0),ad(Opcode.LOADN,5,23),abc(Opcode.CALL,4,2,1));
  mark("end");
  put(ad(Opcode.LOADN,4,31),abc(Opcode.RETURN,4,2,0));
  return proto({maxStackSize:6,numParams:4,instructions:finish()});
}

it.each([false,true])("preserves a converging exit suffix through both distinct effects (work: %s)",hasWork=>{
  const root=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const f of [0,1]){
    root.push(abc(Opcode.GETGLOBAL,1,0,0),0,abc(Opcode.MOVE,2,0,0),abc(Opcode.LOADB,3,1,0),
      abc(Opcode.LOADB,4,0,0),abc(Opcode.LOADB,5,f,0),abc(Opcode.MOVE,6,1,0),
      abc(Opcode.CALL,2,5,2),abc(Opcode.CALL,1,2,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:7,children:[exitSuffix(hasWork)],constants:strings("print"),instructions:root});
  if(hasWork)expect(sourceOf(main)).toMatch(/\(23\)/);
  observe(main,hasWork?"23\n31\n17\n31\n":"31\n31\n");
});


function gatedInputs(ordered:boolean, wrongExit:boolean) {
  const {put,mark,go,finish,labels}=assembler();
  put(abc(Opcode.MOVE,5,2,0),ad(Opcode.LOADN,7,1),ad(Opcode.LOADN,11,2),
    abc(Opcode.LOADNIL,12,0,0),ad(Opcode.LOADN,6,1));
  go(Opcode.FORNPREP,5,"zero");
  mark("cold");
  go(Opcode.JUMPIFNOT,3,"hot");
  for(const first of [true,false]){
    if(!first)mark("hot");
    if(ordered){
      if(!first)put(abc(Opcode.LOADNIL,13,0,0));
      go(Opcode.JUMPIFNOTLT,7,"reportIndex",11);
      go(Opcode.JUMP,0,"again");
    }else {
      put(abc(Opcode.GETTABLE,8,0,7),abc(Opcode.MOVE,9,1,0),abc(Opcode.MOVE,10,8,0),abc(Opcode.CALL,9,2,2));
      go(Opcode.JUMPIFEQ,9,"reportIndex",12);
      go(Opcode.JUMP,0,"again");
    }
  }
  mark("reportIndex");
  put(abc(Opcode.MOVE,9,1,0),abc(Opcode.MOVE,10,7,0),abc(Opcode.CALL,9,2,1));
  mark("again");
  go(Opcode.FORNLOOP,5,"hot");
  if(ordered){
    go(Opcode.JUMPIF,3,"done");
    go(Opcode.JUMP,0,"done");
  }
  mark("zero");
  if(ordered){
    go(Opcode.JUMPIF,3,wrongExit?"other":"done");
    go(Opcode.JUMP,0,"done");
  }
  mark("done");
  put(abc(Opcode.RETURN,0,1,0));
  if(ordered&&wrongExit){
    mark("other");
    put(abc(Opcode.MOVE,9,1,0),ad(Opcode.LOADN,10,99),abc(Opcode.CALL,9,2,1),abc(Opcode.RETURN,0,1,0));
  }
  return {child:proto({numParams:4,maxStackSize:14,instructions:finish()}),labels};
}

it.each([
  {ordered:false,wrongExit:false},
  {ordered:true,wrongExit:false},
  {ordered:true,wrongExit:true},
])("proves matched compare paths including separate truth exits ($ordered, $wrongExit)",({ordered,wrongExit})=>{
  const {child,labels}=gatedInputs(ordered,wrongExit);
  const input=decode(child).module.prototypes[0]!;
  const normalized=shareNumericFirstEntryPackets(input);
  if(wrongExit)expect(normalized).toBe(input);
  else expect(normalized.instructions.find(i=>i.pc===labels.get("cold")))
    .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
  const root=[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.NEWTABLE,1,0,0),2,
    ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,7),abc(Opcode.SETLIST,1,2,3),1];
  for(const count of [0,2])for(const flag of [0,1]){
    root.push(abc(Opcode.MOVE,2,0,0),abc(Opcode.MOVE,3,1,0),abc(Opcode.GETGLOBAL,4,0,0),0,
      ad(Opcode.LOADN,5,count),abc(Opcode.LOADB,6,flag,0),abc(Opcode.CALL,2,5,1));
  }
  root.push(abc(Opcode.RETURN,0,1,0));
  const main=proto({maxStackSize:7,children:[child],constants:strings("print"),instructions:root});
  observe(main, ordered?(wrongExit?"99\n2\n2\n":"2\n2\n"):"3\n1\n7\n2\n3\n1\n7\n2\n",
    {...main,children:[{...child,instructions:[...normalized.code]}]});
});
