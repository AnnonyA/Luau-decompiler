import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.js";
import {abc,ad,CaptureType,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["same lookup","different key","retained scratch","extra lookup","ascending"] as const)(
  "routes only a proved copied first iteration to the actual native step (%s)",variant=>{
    const words=[
      ad(Opcode.LOADN,3,1),
      ad(Opcode.LOADN,5,3),
      ad(Opcode.LOADN,4,variant==="ascending"?1:-1),
      ad(Opcode.FORNPREP,3,9), // 3 -> 13
      abc(Opcode.MOVE,6,0,0),
      ad(Opcode.JUMPIFNOT,6,4), // 5 -> 10
      abc(Opcode.GETTABLE,7,1,variant==="different key"?4:5),
      variant==="extra lookup"?abc(Opcode.GETTABLE,8,1,5):ad(Opcode.JUMPIFNOT,6,2),
      abc(Opcode.MOVE,8,7,0),
      ad(Opcode.JUMP,0,1), // 9 -> 11
      abc(Opcode.GETTABLE,8,1,5),
      abc(Opcode.SETTABLE,variant==="retained scratch"?7:8,2,5),
      ad(Opcode.FORNLOOP,3,-3), // 12 -> 10
      abc(Opcode.RETURN,2,2,0),
    ];
    const before=decode(proto({numParams:3,maxStackSize:9,instructions:words})).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same lookup"){
      expect(after).toBe(before);
      return;
    }
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
    expect([...before.code].filter((op,n)=>op!==after.code[n])).toHaveLength(1);
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNLOOP)?.jumpTarget).toBe(10);
  });

it.each(["matched fresh cell","different following guard","different product","missing close"] as const)(
  "links the initial multiplication inside a generic loop without combining distinct captures (%s)",variant=>{
    const child=proto({maxStackSize:1,numUpvalues:1,
      instructions:[abc(Opcode.GETUPVAL,0,0,0),abc(Opcode.RETURN,0,2,0)]});
    const words:number[]=[], boundaries=new Map<string,number>();
    const jumps:Array<[number,Opcode,number,string]>=[];
    const label=(s:string)=>boundaries.set(s,words.length);
    const jump=(o:Opcode,a:number,to:string,aux?:number)=>{
      jumps.push([words.length,o,a,to]);words.push(0);if(aux!==undefined)words.push(aux);
    };
    jump(Opcode.FORGPREP,0,"outerLatch");
    label("outer");
    words.push(ad(Opcode.LOADN,5,3),ad(Opcode.LOADN,7,1),ad(Opcode.LOADN,6,1));
    jump(Opcode.FORNPREP,5,"after");
    label("cold");
    words.push(ad(Opcode.LOADN,8,2),abc(Opcode.MOVE,10,4,0));
    jump(Opcode.JUMPIFNOT,10,"lateProduct");
    words.push(abc(Opcode.MUL,11,7,8));
    jump(Opcode.JUMPIFNOT,10,"lateProduct");
    words.push(abc(Opcode.MOVE,12,11,0));
    jump(Opcode.JUMP,0,"common");
    label("lateProduct");
    words.push(abc(Opcode.MUL,12,7,variant==="different product"?6:8));
    label("common");
    words.push(ad(Opcode.NEWCLOSURE,13,0),abc(Opcode.CAPTURE,1,12,0),
      variant==="missing close"?abc(Opcode.NOP):abc(Opcode.CLOSEUPVALS,12,0,0));
    jump(Opcode.FORNLOOP,5,"hot");
    jump(Opcode.JUMP,0,"after");
    label("hot");
    words.push(ad(Opcode.LOADN,8,2));
    jump(Opcode.JUMP,0,"lateProduct");
    label("after");
    jump(Opcode.JUMPIFNOT,4,"following");
    words.push(ad(Opcode.LOADN,11,9));
    label("following");
    jump(Opcode.JUMPIFNOT,variant==="different following guard"?3:4,"outerLatch");
    words.push(abc(Opcode.MOVE,9,11,0));
    label("outerLatch");
    jump(Opcode.FORGLOOP,0,"outer",2);
    words.push(abc(Opcode.RETURN,0,1,0));
    for(const [pc,op,a,to] of jumps)words[pc]=ad(op,a,boundaries.get(to)!-pc-1);
    const before=decode(proto({children:[child],numParams:3,maxStackSize:14,instructions:words})).module.prototypes.at(-1)!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="matched fresh cell"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===boundaries.get("cold"))).toMatchObject({opcode:Opcode.JUMP,jumpTarget:boundaries.get("hot")});
    expect([...before.code].filter((op,n)=>op!==after.code[n])).toHaveLength(1);
  });

it.each(["same reader", "different reader", "different comparison", "different bypass", "different arity"] as const)(
  "shares only the same upvalue call, numeric comparison and exits (%s)", variant => {
    const words: number[] = [], labels = new Map<string, number>();
    const patches: Array<[number, Opcode, number, string]> = [];
    const label = (name: string) => labels.set(name, words.length);
    const jump = (op: Opcode, a: number, to: string, aux?: number) => {
      patches.push([words.length, op, a, to]);
      words.push(0);
      if (aux !== undefined) words.push(aux);
    };
    const packet = (hot: boolean) => {
      words.push(abc(Opcode.GETUPVAL, 7, hot && variant === "different reader" ? 1 : 0));
      words.push(abc(Opcode.CALL, 7, 1, hot && variant === "different arity" ? 3 : 2));
      jump(Opcode.JUMPXEQKN, 7, "hit", hot && variant === "different comparison" ? 1 : 0);
      jump(Opcode.JUMP, 0, hot && variant === "different bypass" ? "hit" : "step");
    };
    words.push(ad(Opcode.LOADN, 3, 3), ad(Opcode.LOADN, 5, 1), ad(Opcode.LOADN, 4, 1));
    jump(Opcode.FORNPREP, 3, "exhausted");
    label("cold");
    jump(Opcode.JUMPIF, 0, "hot");
    packet(false);
    label("hot");
    packet(true);
    label("hit");
    words.push(abc(Opcode.SETTABLE, 7, 2, 5));
    label("step");
    jump(Opcode.FORNLOOP, 3, "hot");
    label("exhausted");
    words.push(abc(Opcode.RETURN, 2, 2));
    for (const [pc, op, a, to] of patches) words[pc] = ad(op, a, labels.get(to)! - pc - 1);
    const readerLoop = proto({numParams: 3, numUpvalues: 2, maxStackSize: 10, constants: [
      {kind: "number", value: 3}, {kind: "number", value: 4},
    ], instructions: words});
    const before = decode(readerLoop).module.prototypes[0]!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant !== "same reader") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === labels.get("cold")))
      .toMatchObject({opcode: Opcode.JUMP, jumpTarget: labels.get("hot")});
    expect([...before.code].filter((op, n) => op !== after.code[n])).toHaveLength(1);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const factory = proto({numParams: 2, children: [readerLoop], instructions: [
      ad(Opcode.NEWCLOSURE, 2, 0), abc(Opcode.CAPTURE, CaptureType.VAL, 0),
      abc(Opcode.CAPTURE, CaptureType.VAL, 1), abc(Opcode.RETURN, 2, 2),
    ]});
    const source = sourceOf(proto({children: [factory], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-first-entry-reader-"));
    try {
      const file = join(dir, "reader.luau");
      writeFileSync(file, `
local make = (function()
${source}
end)()
for _, entry in ipairs({false, true}) do
  local n = 0
  local run = make(function()
    n += 1
    print("read", n)
    if n == 2 then return 4 end
    return 3
  end, function() error("wrong reader") end)
  local r = run(entry, nil, {})
  print(n, r[1], r[2], r[3])
end
`);
      const trace = "read\t1\nread\t2\nread\t3\n3\t3\tnil\t3\n";
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(trace.repeat(2));
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

it.each(["numeric guard", "parameter guard", "distinct exit"] as const)(
  "bypasses a first-entry branch only when its register is native numeric (%s)", variant => {
    const body = proto({numParams: 3, maxStackSize: 9, instructions: [
      abc(Opcode.MOVE, 3, 1),
      ad(Opcode.LOADN, 5, 1),
      ad(Opcode.LOADN, 4, 1),
      ad(Opcode.FORNPREP, 3, 11),                      // zero trip -> 15
      ad(Opcode.JUMPIF, variant === "parameter guard" ? 0 : 3, 4), // first trip -> 9 if true
      abc(Opcode.MOVE, 7, 2),
      ad(Opcode.LOADN, 8, -1),
      abc(Opcode.CALL, 7, 2, 1),
      ad(Opcode.JUMP, 0, 3),
      abc(Opcode.MOVE, 7, 2),
      abc(Opcode.MOVE, 8, 5),
      abc(Opcode.CALL, 7, 2, 1),
      ad(Opcode.FORNLOOP, 3, -4),                      // native backedge -> 9
      ad(Opcode.LOADN, 7, 11),
      ad(Opcode.JUMP, 0, 1),
      ad(Opcode.LOADN, 7, variant === "distinct exit" ? 22 : 11),
      abc(Opcode.RETURN, 7, 2),
    ]});
    const before = decode(body).module.prototypes[0]!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant !== "numeric guard") {
      expect(after).toBe(before);
      return;
    }
    expect(after.instructions.find(i => i.pc === 4))
      .toMatchObject({opcode: Opcode.JUMP, jumpTarget: 9});
    expect(after.instructions.find(i => i.pc === 3)?.jumpTarget).toBe(13);
    expect(after.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(9);

    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const program = sourceOf(proto({children: [body], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-first-guard-"));
    try {
      const file = join(dir, "guard.luau");
      writeFileSync(file, `
local run = (function()
${program}
end)()
local function mark(index) print("iteration", index) end
print(run(false, "2", mark))
print(run(true, 0, mark))
`);
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(
        "iteration\t1\niteration\t2\n11\n11\n",
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

it.each(["same packet", "different fallback", "different tested value", "different target"] as const)(
  "shares a lookup and FASTCALL1 only with its exact fallback and test successors (%s)", variant => {
    const words:number[] = [];
    const labels=new Map<string,number>(), fixups:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(op:Opcode,a:number,destination:string,aux?:number)=>{
      fixups.push([words.length,op,a,destination]); words.push(0);
      if(aux!==undefined)words.push(aux);
    };
    const packet=(hot:boolean)=>{
      const other=hot&&variant==="different fallback";
      words.push(abc(Opcode.GETTABLE,7,1,hot&&variant==="different tested value"?4:5));
      words.push(abc(Opcode.FASTCALL1,40,7,3),abc(Opcode.MOVE,9,7),
        ad(Opcode.GETIMPORT,8,other?3:2),other?0x40100000:0x40000000,
        abc(Opcode.CALL,8,2,2),ad(Opcode.LOADK,9,4));
      jump(Opcode.JUMPIFEQ,8,hot&&variant==="different target"?"step":"store",9);
      jump(Opcode.JUMP,0,"step");
    };
    words.push(ad(Opcode.LOADN,3,3),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"exit");
    label("cold"); jump(Opcode.JUMPIF,0,"hot"); packet(false);
    label("hot"); packet(true);
    label("store"); words.push(abc(Opcode.SETTABLE,7,2,5));
    label("step"); jump(Opcode.FORNLOOP,3,"hot");
    label("exit"); words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,a,target] of fixups)words[pc]=ad(op,a,labels.get(target)!-pc-1);
    const body=proto({numParams:3,maxStackSize:11,constants:[
      {kind:"string",value:"type"},{kind:"string",value:"typeof"},
      {kind:"import",path:["type"]},{kind:"import",path:["typeof"]},
      {kind:"string",value:"number"},
    ],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same packet"){
      expect(after).toBe(before);
      return;
    }
    expect(after.instructions.find(op=>op.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([labels.get("cold")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const source=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-fastcall-packet-"));
    try{
      const file=join(dir,"packet.luau");
      writeFileSync(file,`
local run=(function()
${source}
end)()
for _,entry in ipairs({false,true}) do
  local values=setmetatable({}, {__index=function(_,n)
    print("read",n)
    if n==2 then return "skip" end
    return n*10
  end})
  local result=run(entry,values,{})
  print(result[1],result[2],result[3])
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        "read\t1\nread\t2\nread\t3\n10\tnil\t30\n".repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same CAPTURE VAL", "different slot", "reference cell"] as const)(
  "shares an exact fast fill whose loop exits allocate equivalent closures (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>(), fixups:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,destination:string)=>{
      fixups.push([words.length,opcode,a,destination]);words.push(0);
    };
    const fill=()=>words.push(abc(Opcode.FASTCALL1,42,5,3),abc(Opcode.MOVE,8,5),
      ad(Opcode.GETIMPORT,7,2),0x80000400,abc(Opcode.CALL,7,2,2));
    words.push(abc(Opcode.MOVE,3,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"zero");label("cold");
    jump(Opcode.JUMPIFNOT,0,"hot");fill();jump(Opcode.JUMP,0,"store");
    label("hot");fill();words.push(abc(Opcode.NOP));
    label("store");words.push(abc(Opcode.SETTABLE,5,2,7));jump(Opcode.FORNLOOP,3,"hot");
    label("exhausted");
    words.push(ad(Opcode.NEWCLOSURE,3,0),abc(Opcode.CAPTURE,0,2));
    jump(Opcode.JUMP,0,"return");
    label("zero");words.push(ad(Opcode.NEWCLOSURE,3,0),
      abc(Opcode.CAPTURE,variant==="reference cell"?1:0,variant==="different slot"?0:2));
    label("return");words.push(abc(Opcode.RETURN,3,2));
    for(const [pc,op,a,destination] of fixups)words[pc]=ad(op,a,labels.get(destination)!-pc-1);
    const body=proto({numParams:3,maxStackSize:9,constants:[
      {kind:"string",value:"string"},{kind:"string",value:"char"},{kind:"import",path:["string","char"]},
    ],children:[proto({numUpvalues:1,maxStackSize:1,
      instructions:[abc(Opcode.GETUPVAL,0,0),abc(Opcode.RETURN,0,2)]})],instructions:words});
    const module=decode(body).module, before=module.prototypes[module.mainProtoId]!;
    const after=shareNumericFirstEntryPackets(before,module.prototypes);
    if(variant!=="same CAPTURE VAL"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNPREP)?.jumpTarget).toBe(labels.get("exhausted"));
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-value-exit-"));
    try{
      const file=join(dir,"value-exit.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
for _, guard in ipairs({true,false}) do
  local zero={}
  local positive={}
  local z=run(guard,0,zero)
  local p=run(guard,2,positive)
  print(z()==zero,p()==positive,z~=p,#zero,positive[string.char(1)],positive[string.char(2)])
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("true\ttrue\ttrue\t0\t1\t2\n".repeat(2));
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same exit selector", "different exit selector", "observed scratch"] as const)(
  "joins a copied native entry with exact exit selectors and dead scratch (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>(), fixups:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,destination:string)=>{
      fixups.push([words.length,opcode,a,destination]);words.push(0);
    };
    words.push(abc(Opcode.MOVE,4,1),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,5,1));
    jump(Opcode.FORNPREP,4,"zero");
    label("cold");jump(Opcode.JUMPIFNOT,0,"hot");
    words.push(abc(Opcode.ADD,8,6,3));jump(Opcode.JUMP,0,"store");
    label("hot");words.push(abc(Opcode.ADD,9,6,3),abc(Opcode.MOVE,8,9));
    label("store");words.push(abc(Opcode.GETTABLE,10,2,8),abc(Opcode.SETTABLE,10,2,6));
    jump(Opcode.FORNLOOP,4,"hot");
    label("exhausted");words.push(abc(Opcode.MOVE,11,0));
    jump(Opcode.JUMPIFNOT,11,"first");jump(Opcode.JUMP,0,"second");
    label("zero");words.push(abc(Opcode.MOVE,11,variant==="different exit selector"?1:0));
    jump(Opcode.JUMPIFNOT,11,"first");
    label("second");words.push(abc(Opcode.RETURN,variant==="observed scratch"?9:2,2));
    label("first");words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,a,destination] of fixups)words[pc]=ad(op,a,labels.get(destination)!-pc-1);
    const body=proto({numParams:4,maxStackSize:12,instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same exit selector"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNPREP)?.jumpTarget).toBe(labels.get("exhausted"));
  },
);

it.each(["same reader","different reader","different comparison","unknown step guard"] as const)(
  "shares copied nullary readers only when both comparisons and protected lanes agree (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string,aux?:number)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
      if(aux!==undefined)words.push(aux);
    };
    const packet=(hot:boolean)=>{
      words.push(abc(Opcode.GETUPVAL,7,hot&&variant==="different reader"?1:0),
        abc(Opcode.CALL,7,1,2),ad(Opcode.LOADN,9,hot&&variant==="different comparison"?3:2));
    };
    words.push(abc(Opcode.MOVE,3,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"exit");
    label("cold");jump(Opcode.JUMPIF,0,"hot");packet(false);
    jump(Opcode.JUMPIFEQ,7,"yes",9);jump(Opcode.JUMP,0,"no");
    label("hot");packet(true);
    jump(Opcode.JUMPIFNOT,variant==="unknown step guard"?0:4,"no");
    jump(Opcode.JUMPIFEQ,7,"yes",9);
    label("no");words.push(abc(Opcode.LOADB,8,0,1));
    label("yes");words.push(abc(Opcode.LOADB,8,1),abc(Opcode.SETTABLE,8,2,5));
    jump(Opcode.FORNLOOP,3,"hot");label("exit");words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:3,numUpvalues:2,maxStackSize:10,instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same reader"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const factory=proto({numParams:2,children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,2,0),abc(Opcode.CAPTURE,0,0),abc(Opcode.CAPTURE,0,1),abc(Opcode.RETURN,2,2),
    ]});
    const src=sourceOf(proto({children:[factory],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-copied-reader-"));
    try{
      const file=join(dir,"reader.luau");
      writeFileSync(file,`local make=assert(loadstring(${JSON.stringify(src)}))()
for _, guard in ipairs({false,true}) do
  local count=0
  local run=make(function() count+=1;print("read",count);return count end,function() error("wrong reader") end)
  local result=run(guard,3,{})
  print(result[1],result[2],result[3],count)
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        "read\t1\nread\t2\nread\t3\nfalse\ttrue\tfalse\t3\n".repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same fill","different method","different exit"] as const)(
  "merges copied method fills only with an identical shared store and exit (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
    };
    const packet=(hot:boolean)=>words.push(abc(Opcode.MOVE,9,5),abc(Opcode.MOVE,10,5),
      abc(Opcode.NAMECALL,7,0),hot&&variant==="different method"?1:0,abc(Opcode.CALL,7,4,2));
    words.push(abc(Opcode.MOVE,3,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"zero");
    label("cold");packet(false);
    label("store");words.push(abc(Opcode.SUBK,6,5,2),abc(Opcode.SETTABLE,6,2,7));
    jump(Opcode.FORNLOOP,3,"hot");
    label("exhausted");words.push(ad(Opcode.LOADN,6,11));jump(Opcode.JUMP,0,"end");
    label("hot");packet(true);jump(Opcode.JUMP,0,"store");
    label("zero");words.push(ad(Opcode.LOADN,6,variant==="different exit"?12:11));
    label("end");words.push(abc(Opcode.RETURN,6,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:3,maxStackSize:11,constants:[
      {kind:"string",value:"sub"},{kind:"string",value:"other"},{kind:"number",value:1},
    ],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same fill"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNPREP)?.jumpTarget).toBe(labels.get("exhausted"));
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-shared-method-fill-"));
    try{
      const file=join(dir,"method.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
local object={}
function object:sub(a,b) assert(self==object);print("method",a,b);return "k"..a end
local data={}
print(run(object,0,data),next(data))
print(run(object,2,data),data.k1,data.k2)
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        "11\tnil\nmethod\t1\t1\nmethod\t2\t2\n11\t0\t1\n",
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same reader", "different upvalue", "observed scratch"] as const)(
  "shares copied upvalue loads only at their common nullary call (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
    };
    words.push(abc(Opcode.MOVE,3,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"exit");
    label("cold");jump(Opcode.JUMPIF,0,"hot");
    words.push(abc(Opcode.GETUPVAL,7,variant==="different upvalue"?1:0));
    jump(Opcode.JUMP,0,"invoke");
    label("hot");jump(Opcode.JUMPIFNOT,2,"load");
    words.push(abc(Opcode.GETUPVAL,9,0),abc(Opcode.MOVE,7,9));
    jump(Opcode.JUMP,0,"invoke");
    label("load");words.push(abc(Opcode.GETUPVAL,7,0));
    label("invoke");words.push(abc(Opcode.CALL,7,1,2));
    words.push(abc(Opcode.SETTABLE,variant==="observed scratch"?9:7,2,5));
    jump(Opcode.FORNLOOP,3,"hot");
    label("exit");words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const loop=proto({numParams:3,numUpvalues:2,maxStackSize:10,instructions:words});
    const before=decode(loop).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same reader"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...before.code].flatMap((word,i)=>word===after.code[i]?[]:[i])).toEqual([labels.get("cold")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const factory=proto({numParams:2,children:[loop],instructions:[
      ad(Opcode.NEWCLOSURE,2,0),abc(Opcode.CAPTURE,0,0),abc(Opcode.CAPTURE,0,1),abc(Opcode.RETURN,2,2),
    ]});
    const src=sourceOf(proto({children:[factory],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-shared-upvalue-callee-"));
    try{
      const file=join(dir,"reader.luau");
      writeFileSync(file,`local make=assert(loadstring(${JSON.stringify(src)}))()
for _, flag in ipairs({false,true}) do
  local n=0
  local run=make(function() n+=1;print("read",n);return n*10 end,function() error("wrong reader") end)
  print(#run(flag,0,{}),n)
  local result=run(flag,2,{})
  print(result[1],result[2],n)
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        "0\t0\nread\t1\nread\t2\n10\t20\t2\n".repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same type frontier","different comparison","different fallback","same copied exit","different copied exit","runtime step","runtime step different comparison"] as const)(
  "rejoins a copied typed input without dropping the concatenation loop (%s)", variant=>{
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string,aux?:number)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
      if(aux!==undefined)words.push(aux);
    };
    const dynamicStep=variant==="runtime step"||variant==="runtime step different comparison";
    const copiedExit=variant==="same copied exit"||variant==="different copied exit";
    const packet=(hot:boolean)=>{
      const other=hot&&variant==="different fallback";
      words.push(abc(Opcode.GETTABLE,7,1,5),abc(Opcode.FASTCALL1,40,7,3),
        abc(Opcode.MOVE,9,7),ad(Opcode.GETIMPORT,8,other?3:2),other?0x40100000:0x40000000,
        abc(Opcode.CALL,8,2,2));
      jump(Opcode.JUMPXEQKS,8,"concat",0x80000000|(hot&&(variant==="different comparison"||variant==="runtime step different comparison")?5:4));
      words.push(ad(Opcode.LOADN,9,1),abc(Opcode.MOD,8,7,9),ad(Opcode.LOADN,9,0));
      if(copiedExit) {
        jump(Opcode.JUMPIFNOTEQ,8,"step",9);
        jump(Opcode.JUMP,0,"concat");
      } else jump(Opcode.JUMP,0,"test");
    };
    words.push(abc(Opcode.MOVE,3,2),ad(Opcode.LOADN,5,1),dynamicStep?abc(Opcode.MOVE,4,4):ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"exit");
    label("cold");jump(Opcode.JUMPIF,0,"hot");packet(false);
    label("hot");packet(true);
    if(!copiedExit){label("test");jump(Opcode.JUMPIFNOTEQ,8,"step",9);}
    label("concat");words.push(abc(Opcode.MOVE,9,6),abc(Opcode.MOVE,10,7),abc(Opcode.CONCAT,6,9,10));
    label("step");jump(Opcode.FORNLOOP,3,"hot");
    if(copiedExit){words.push(ad(Opcode.LOADN,7,4));jump(Opcode.JUMP,0,"done");}
    label("exit");
    if(copiedExit)words.push(ad(Opcode.LOADN,7,variant==="different copied exit"?9:4));
    label("done");words.push(abc(Opcode.RETURN,6,copiedExit?3:2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:7,maxStackSize:11,constants:[
      {kind:"string",value:"type"},{kind:"string",value:"typeof"},
      {kind:"import",path:["type"]},{kind:"import",path:["typeof"]},
      {kind:"string",value:"number"},{kind:"string",value:"string"},
    ],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same type frontier"&&variant!=="same copied exit"&&variant!=="runtime step"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-copy-type-frontier-"));
    try{
      const file=join(dir,"concat.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
for _, gate in ipairs({true,false}) do
  local values=setmetatable({}, {__index=function(_, i) print("read",i);if i==1 then return "a" elseif i==2 then return 2 else return 3.5 end end})
  print(run(gate,values,0,nil,1,nil,"prefix"))
  print(run(gate,values,3,nil,1,nil,"prefix"))
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        (copiedExit?"prefix\t4\nread\t1\nread\t2\nread\t3\nprefixa2\t4\n":
          "prefix\nread\t1\nread\t2\nread\t3\nprefixa2\n").repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same arguments", "different argument", "same product", "different product"] as const)(
  "keeps observable method calls when sharing a numeric first entry (%s)", variant=>{
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
    };
    const product=variant==="same product"||variant==="different product";
    const call=()=>words.push(abc(Opcode.NAMECALL,6,1,0),0,abc(Opcode.CALL,6,4,2));
    words.push(abc(Opcode.MOVE,3,2),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"exit");
    label("cold");jump(Opcode.JUMPIF,0,"hot");
    if(product)words.push(abc(Opcode.MUL,13,1,5));
    words.push(abc(Opcode.MOVE,8,5),abc(Opcode.MOVE,9,product?13:5));call();
    jump(Opcode.JUMP,0,"store");
    label("hot");
    if(product)words.push(abc(Opcode.MUL,12,1,variant==="different product"?4:5));
    words.push(abc(Opcode.MOVE,8,5),abc(Opcode.MOVE,10,5));
    jump(Opcode.JUMPIFNOT,10,"alternate");
    if(variant==="different argument")words.push(ad(Opcode.LOADN,9,99));
    else words.push(abc(Opcode.MOVE,9,product?12:10));
    call();jump(Opcode.JUMP,0,"store");
    label("alternate");words.push(ad(Opcode.LOADN,9,88));call();
    label("store");words.push(abc(Opcode.MOVE,11,6));
    jump(Opcode.FORNLOOP,3,"hot");
    label("exit");words.push(abc(Opcode.RETURN,11,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:3,maxStackSize:14,constants:[{kind:"string",value:"visit"}],
      instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant.startsWith("different")){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...before.code].flatMap((word,i)=>word===after.code[i]?[]:[i])).toEqual([labels.get("cold")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-copied-numeric-method-"));
    try{
      const file=join(dir,"method.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
for _, gate in ipairs({true,false}) do
  local receiver=setmetatable({}, {__mul=function(_,i)
    print("multiply",i)
    return i
  end, __index=function(self, key)
    print("lookup",key)
    return function(actual,a,b)
      assert(actual==self)
      print("effect",a,b)
      return a+b
    end
  end})
  print("final",run(gate,receiver,0))
  print("final",run(gate,receiver,2))
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        ("final\tnil\n" +
          [1,2].map(i=>(product?`multiply\t${i}\n`:"")+`lookup\tvisit\neffect\t${i}\t${i}\n`).join("") +
          "final\t4\n").repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same exit","different exit"] as const)(
  "shares the copied head of a common method without dropping either length exit (%s)", variant=>{
    const words:number[]=[];
    const labels=new Map<string,number>(), patches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string)=>{
      patches.push([words.length,opcode,a,to]);words.push(0);
    };
    words.push(abc(Opcode.MOVE,3,2),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"zero");
    label("cold");jump(Opcode.JUMPIFNOT,0,"hot");
    words.push(abc(Opcode.MUL,11,1,5),abc(Opcode.MOVE,8,11));
    jump(Opcode.JUMP,0,"method");
    label("hot");words.push(abc(Opcode.MUL,11,1,5),abc(Opcode.MOVE,8,11));
    label("method");words.push(abc(Opcode.NAMECALL,6,1,0),0,abc(Opcode.CALL,6,3,2));
    jump(Opcode.FORNLOOP,3,"hot");
    label("exhausted");words.push(abc(Opcode.LENGTH,10,1,0));jump(Opcode.JUMP,0,"return");
    label("zero");words.push(abc(Opcode.LENGTH,10,variant==="same exit"?1:2,0));
    label("return");words.push(abc(Opcode.RETURN,10,2));
    for(const [pc,op,a,to] of patches)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:3,maxStackSize:12,constants:[{kind:"string",value:"visit"}],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant==="different exit"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNPREP)?.jumpTarget).toBe(labels.get("exhausted"));
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-shared-method-length-"));
    try{
      const file=join(dir,"method.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
local object=setmetatable({}, {
  __len=function() print("length");return 4 end,
  __mul=function(_,i) print("product",i);return i end,
  __index=function(_,key)
    print("lookup",key)
    return function(_,value) print("call",value);return value end
  end,
})
for _, gate in {false,true} do
  print("result",run(gate,object,0))
  print("result",run(gate,object,2))
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        ("length\nresult\t4\nproduct\t1\nlookup\tvisit\ncall\t1\n" +
         "product\t2\nlookup\tvisit\ncall\t2\nlength\nresult\t4\n").repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same read", "different key", "live scratch", "unknown guard"] as const)(
  "joins a copied index packet before an effectful read only when all live values agree (%s)", variant => {
    const words: number[] = [], labels = new Map<string, number>();
    const patches: Array<[number, Opcode, number, string]> = [];
    const label = (name: string) => labels.set(name, words.length);
    const jump = (op: Opcode, a: number, to: string) => {
      patches.push([words.length, op, a, to]);
      words.push(0);
    };
    words.push(ad(Opcode.LOADN, 11, 99), ad(Opcode.LOADN, 3, 3),
      ad(Opcode.LOADN, 5, 1), ad(Opcode.LOADN, 4, 1));
    jump(Opcode.FORNPREP, 3, "exit");
    label("cold");
    jump(Opcode.JUMPIFNOT, 0, "hot");
    words.push(abc(Opcode.ADD, 7, 5, 3), abc(Opcode.SUBK, 8, 7, 0));
    label("read");
    words.push(abc(Opcode.GETTABLE, 9, 1, 8), abc(Opcode.SETTABLE, 9, 2, 5));
    if (variant === "live scratch") words.push(abc(Opcode.SETTABLE, 11, 2, 3));
    jump(Opcode.JUMP, 0, "step");
    label("hot");
    words.push(abc(Opcode.ADD, 11, 5, 3), abc(Opcode.MOVE, 7, 11));
    jump(Opcode.JUMPIFNOT, variant === "unknown guard" ? 9 : 4, "alternative");
    words.push(abc(Opcode.SUBK, 11, 7, variant === "different key" ? 1 : 0),
      abc(Opcode.MOVE, 8, 11));
    jump(Opcode.JUMP, 0, "read");
    label("alternative");
    words.push(abc(Opcode.SUBK, 8, 7, 1));
    jump(Opcode.JUMP, 0, "read");
    label("step");
    jump(Opcode.FORNLOOP, 3, "hot");
    label("exit");
    words.push(abc(Opcode.RETURN, 2, 2));
    for (const [pc, op, a, to] of patches) words[pc] = ad(op, a, labels.get(to)! - pc - 1);
    const input = proto({numParams: 3, maxStackSize: 12, constants: [
      {kind: "number", value: 1}, {kind: "number", value: 2},
    ], instructions: words});
    const before = decode(input).module.prototypes[0]!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant !== "same read") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === labels.get("cold")))
      .toMatchObject({opcode: Opcode.JUMP, jumpTarget: labels.get("hot")});
    expect([...before.code].filter((op, n) => op !== after.code[n])).toHaveLength(1);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const source = sourceOf(proto({children: [input], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-first-entry-index-"));
    try {
      const file = join(dir, "index.luau");
      writeFileSync(file, `
local run = (function()
${source}
end)()
for _, cold in ipairs({false, true}) do
  local values = setmetatable({}, {__index = function(_, k) print("read", k); return k * 10 end})
  local out = run(cold, values, {})
  print(out[1], out[2], out[3])
end
`);
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000}))
        .toBe("read\t3\nread\t4\nread\t5\n30\t40\t50\n".repeat(2));
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

it.each(["same member", "different member", "different exit", "nil guard", "live scratch"] as const)(
  "shares a copied capture-fill entry without moving reads or combining distinct exits (%s)", variant => {
    const words: number[] = [], labels = new Map<string, number>();
    const patches: Array<[number, Opcode, number, string]> = [];
    const label = (name: string) => labels.set(name, words.length);
    const jump = (o: Opcode, a: number, to: string, aux?: number) => {
      patches.push([words.length, o, a, to]); words.push(0);
      if (aux !== undefined) words.push(aux);
    };
    words.push(ad(Opcode.LOADN, 6, 7), ad(Opcode.LOADN, 3, 3), ad(Opcode.LOADN, 5, 1), ad(Opcode.LOADN, 4, 1));
    jump(Opcode.FORNPREP, 3, "empty");
    label("cold");
    jump(Opcode.JUMPIFNOT, 0, "hot");
    words.push(abc(Opcode.ADD, 7, 5, 3), abc(Opcode.SUBK, 8, 7, 0),
      abc(Opcode.GETTABLE, 9, 1, 8), abc(Opcode.GETTABLEKS, 10, 9), 1);
    jump(Opcode.JUMP, 0, "test");
    label("hot");
    words.push(abc(Opcode.ADD, 11, 5, 3), abc(Opcode.MOVE, 7, 11),
      abc(Opcode.SUBK, 8, 7, 0), abc(Opcode.GETTABLE, 9, 1, 8),
      abc(Opcode.GETTABLEKS, 10, 9), variant === "different member" ? 2 : 1);
    label("test");
    jump(Opcode.JUMPXEQKN, 10, "step", 0);
    words.push(abc(Opcode.SETTABLE, 10, 2, 5));
    label("step");
    jump(Opcode.FORNLOOP, 3, "hot");
    words.push(abc(Opcode.ADD, 8, 6, 6));
    jump(Opcode.JUMP, 0, "exhausted");
    label("empty");
    words.push(abc(Opcode.ADD, 8, 6, variant === "different exit" ? 0 : 6));
    label("exhausted");
    if (variant === "nil guard" || variant === "live scratch") {
      words.push(ad(Opcode.LOADK, 8, variant === "nil guard" ? 3 : 4), abc(Opcode.MOVE, 7, 8));
      jump(Opcode.JUMPIFNOT, 7, "return");
      words.push(abc(Opcode.SETTABLEN, 11, 2, 3));
    }
    label("return");
    words.push(abc(Opcode.RETURN, 2, 2));
    for (const [pc, o, a, to] of patches) words[pc] = ad(o, a, labels.get(to)! - pc - 1);
    const fixture = proto({numParams: 3, maxStackSize: 12, constants: [
      {kind: "number", value: 1}, {kind: "string", value: "read"},
      {kind: "string", value: "other"}, {kind: "nil"}, {kind: "boolean", value: true},
    ], instructions: words});
    const before = decode(fixture).module.prototypes[0]!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant !== "same member" && variant !== "nil guard") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === labels.get("cold")))
      .toMatchObject({opcode: Opcode.JUMP, jumpTarget: labels.get("hot")});
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const src = sourceOf(proto({children: [fixture], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-copy-member-frontier-"));
    try {
      const file = join(dir, "loop.luau");
      writeFileSync(file, `local run=assert(loadstring(${JSON.stringify(src)}))()
for _, cold in ipairs({false, true}) do
  local values=setmetatable({}, {__index=function(_, k)
    print("entry", k)
    return setmetatable({}, {__index=function(_, name)
      print(name, k)
      if k == 4 then return 1 end
      return k * 10
    end})
  end})
  local out=run(cold, values, {})
  print(out[1],out[2],out[3])
end
`);
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(
        "entry\t3\nread\t3\nentry\t4\nread\t4\nentry\t5\nread\t5\n30\tnil\t50\n".repeat(2),
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);
