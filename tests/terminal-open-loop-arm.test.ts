import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {reconstructFunction} from "../src/reconstruct/Reconstructor.ts";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

function loopWithOpenReturn(sideExit: boolean) {
  const words: number[] = [], labels = new Map<string,number>();
  const fixups: Array<[number,Opcode,number,string]> = [];
  const mark=(name:string)=>labels.set(name,words.length);
  const branch=(op:Opcode,a:number,target:string,aux?:number)=>{
    fixups.push([words.length,op,a,target]);
    words.push(0);
    if(aux!==undefined)words.push(aux);
  };

  words.push(ad(Opcode.LOADN,4,0));
  mark("while");
  branch(Opcode.JUMPIFNOTLT,4,"normal",0);
  branch(Opcode.JUMPIF,1,"adapter");
  words.push(abc(Opcode.ADDK,4,4,0));
  branch(Opcode.JUMPBACK,0,"while");
  mark("normal");
  words.push(ad(Opcode.LOADK,7,7),abc(Opcode.MOVE,8,4),abc(Opcode.RETURN,7,3));
  mark("adapter");
  branch(Opcode.JUMP,0,"detached");
  mark("detached");
  words.push(abc(Opcode.MOVE,6,4));
  for(let n=0;n<7;n++){
    words.push(abc(Opcode.GETTABLEN,7,3,n));
    branch(Opcode.JUMPIFNOT,7,n===0&&sideExit?"normal":"next"+n);
    words.push(abc(Opcode.ADDK,6,6,n));
    mark("next"+n);
  }
  words.push(abc(Opcode.MOVE,5,2),abc(Opcode.CALL,5,2,0),abc(Opcode.RETURN,5,0));

  for(const [pc,op,a,target] of fixups)words[pc]=ad(op,a,labels.get(target)!-pc-1);
  return proto({numParams:4,maxStackSize:9,constants:[
    ...Array.from({length:7},(_,i)=>({kind:"number" as const,value:i+1})),
    {kind:"string",value:"normal"},
  ],instructions:words});
}

it.each([false,true])("keeps a detached open return and a distinct fixed exit (shared edge=%s)", sideExit=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const main=proto({children:[loopWithOpenReturn(sideExit)],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]});
  // Keep the original jump adapter in the positive case, so the test
  // exercises the reconstructor rather than normalization deleting it.
  const {module}=decode(main);
  const source=sideExit ? sourceOf(main) : printLuau({kind:"chunk",
    body:reconstructFunction(module,module.prototypes[module.mainProtoId]!).body});
  expect(source).toMatch(/return\s+\w+\(/);
  if(!vm)return;

  const dir=mkdtempSync(join(tmpdir(),"luvex-terminal-open-loop-arm-"));
  try{
    const file=join(dir,"terminal.luau");
    writeFileSync(file,`
local run=(function()
${source}
end)()
local function callback(value)
  print("callback",value)
  return value,nil,"tail"
end
local function observe(...)
  print(select("#",...),...)
end
observe(run(2,false,callback,{}))
observe(run(2,true,callback,{true,false,true,true,false,true,false}))
observe(run(2,true,callback,{false,false,true,true,false,true,false}))
`);
    const normal="2\tnormal\t2\n";
    const first="callback\t14\n3\t14\tnil\ttail\n";
    const second=sideExit?"2\tnormal\t0\n":"callback\t13\n3\t13\tnil\ttail\n";
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(normal+first+second);
  }finally{
    rmSync(dir,{recursive:true,force:true});
  }
});
