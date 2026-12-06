import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {analyzePrototype} from "../src/reconstruct/Reconstructor.ts";
import {separateCycleEntry} from "../src/decode/SeparateCycleEntry.ts";
import {abc, ad, decode, Opcode, proto, sourceOf, strings} from "./helpers.ts";

it.each(["shared header","early return","scalar-only prefix"] as const)(
  "separates an outside cycle entry only if all paths reach the %s", variant=>{
    const words:number[]=[ad(Opcode.LOADN,7,0)];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string,aux?:number)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
      if(aux!==undefined)words.push(aux);
    };
    jump(Opcode.JUMPIF,0,"hot");
    words.push(abc(Opcode.GETTABLEKS,4,1),0);
    jump(Opcode.JUMP,0,"header");
    label("hot");
    if(variant==="early return")jump(Opcode.JUMPIF,0,"exit");
    if(variant==="scalar-only prefix")words.push(abc(Opcode.MOVE,4,2));
    else words.push(abc(Opcode.GETTABLEKS,4,1),1);
    label("header");
    words.push(abc(Opcode.MOVE,5,3),abc(Opcode.MOVE,6,4),abc(Opcode.CALL,5,2,1));
    words.push(abc(Opcode.SUBK,2,2,2),ad(Opcode.LOADN,7,0));
    jump(Opcode.JUMPIFLT,7,"hot",2);
    label("exit");words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:4,maxStackSize:8,constants:[...strings("cold","hot"),{kind:"number",value:1}],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=separateCycleEntry(before);
    if(variant!=="shared header"){expect(after).toBe(before);return;}
    expect(after).not.toBe(before);
    expect(analyzePrototype(before).loops).toHaveLength(0);
    const {cfg,loops}=analyzePrototype(after);
    expect(loops.map(l=>cfg.blocks[l.header]!.startPc)).toEqual([labels.get("header")]);
    expect(after.instructions.filter(i=>i.opcode===Opcode.GETTABLEKS).map(i=>i.aux)).toEqual([0,1,1]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-separate-cycle-entry-"));
    try {
      const file=join(dir,"probe.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
local record=setmetatable({}, {__index=function(_,k) print("read",k); return k end})
for _, flag in {false,true} do
  print("done", run(flag,record,2,function(x) print("use",x) end))
end`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:6000})).toBe(
        "read\tcold\nuse\tcold\nread\thot\nuse\thot\ndone\t0\n"+
        "read\thot\nuse\thot\nread\thot\nuse\thot\ndone\t0\n",
      );
    } finally {rmSync(dir,{recursive:true,force:true});}
  },
);
