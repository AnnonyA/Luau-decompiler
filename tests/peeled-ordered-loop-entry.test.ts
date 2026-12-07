import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,Opcode,proto,sourceOf} from "./helpers.ts";

function factory(threshold:number) {
  const words:number[]=[];
  const labels=new Map<string,number>();
  const edges:Array<[number,Opcode,number,string]>=[];
  const label=(name:string)=>labels.set(name,words.length);
  const jump=(op:Opcode,a:number,to:string,aux?:number)=>{
    edges.push([words.length,op,a,to]);words.push(0);
    if(aux!==undefined)words.push(aux);
  };
  words.push(ad(Opcode.LOADN,3,0),ad(Opcode.LOADN,4,1));
  jump(Opcode.JUMPIFNOT,2,"warmup");
  words.push(ad(Opcode.LOADN,5,threshold));
  jump(Opcode.JUMPIFLT,5,"body",0);
  jump(Opcode.JUMP,0,"right");
  label("body");
  words.push(abc(Opcode.ADD,3,3,4),abc(Opcode.SUB,0,0,4),abc(Opcode.SUB,1,1,4),ad(Opcode.LOADN,5,0));
  label("left"); jump(Opcode.JUMPIFLT,5,"body",0);
  jump(Opcode.JUMP,0,"right");
  label("warmup");words.push(ad(Opcode.LOADN,5,0));
  jump(Opcode.JUMP,0,"left");
  label("right");words.push(ad(Opcode.LOADN,5,0));
  jump(Opcode.JUMPIFNOTLT,5,"done",1);
  jump(Opcode.JUMP,0,"body");
  label("done");words.push(abc(Opcode.RETURN,3,2));
  for(const [pc,op,a,to] of edges) words[pc]=ad(op,a,labels.get(to)!-pc-1);
  const subject=proto({numParams:3,maxStackSize:6,instructions:words});
  return proto({children:[subject],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
}

function observe(source:string, assertions:string) {
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-peeled-ordered-loop-"));
  try{
    const path=join(dir,"loop.luau");
    writeFileSync(path,`local f=assert(loadstring(${JSON.stringify(source)}))()
${assertions}
print("ok")
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000}).trim()).toBe("ok");
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it("reconstructs both short circuit checks of a loop with a copied first test",()=>{
  const source=sourceOf(factory(0));
  expect(source).toMatch(/while .* or /);
  observe(source,`
for _,flag in ipairs({false,true}) do
    assert(f(3,1,flag)==3 and f(0,4,flag)==4)
    assert(f(1,3,flag)==3 and f(0,0,flag)==0)
end`);
});

it("does not equate a different first threshold with the recurrent comparison",()=>{
  const source=sourceOf(factory(2));
  expect(source).not.toMatch(/while .* or /);
  expect(source).toMatch(/a > 2|2 < a/);
  observe(source,"assert(f(1,0,true)==0 and f(1,0,false)==1)");
});
