import {expect,it} from "vitest";
import {shareTypedNumericFrontiers} from "../src/decode/ShareTypedNumericFrontiers.ts";
import {abc,ad,decode,Opcode as O,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

function sample(different=false) {
  const words:number[]=[],labels=new Map<string,number>();
  const edges:[number,O,number,string][]=[];
  const label=(s:string)=>labels.set(s,words.length);
  const j=(o:O,a:number,to:string)=>{edges.push([words.length,o,a,to]);words.push(0);};
  const initialize=()=>{
    words.push(abc(O.MOVE,5,2),ad(O.LOADN,6,1),ad(O.LOADN,7,1));
  };
  const load=(index:number)=>words.push(abc(O.GETTABLE,9,1,index),abc(O.LOADNIL,11));
  const callback=()=>words.push(abc(O.MOVE,8,3),abc(O.CALL,8,2,1));
  // (first-trip selector, input table, limit, observer, independent path)
  j(O.JUMPIF,4,"other");
  initialize();j(O.FORNPREP,5,"done");
  const selector=words.length;
  j(O.JUMPIF,0,"copied");
  load(7);j(O.JUMP,0,"call");
  label("copied");load(7);
  label("call");callback();j(O.FORNLOOP,5,"warm");
  label("done");words.push(abc(O.RETURN,0,1));
  label("warm");load(different?2:7);j(O.JUMP,0,"call");
  label("other");initialize();j(O.FORNPREP,5,"other done");
  label("ordinary");words.push(abc(O.MOVE,9,7));callback();
  j(O.FORNLOOP,5,"ordinary");
  label("other done");words.push(abc(O.RETURN,0,1));
  for(const [pc,op,a,to] of edges)words[pc]=ad(op,a,labels.get(to)!-pc-1);
  return {chunk:proto({numParams:5,maxStackSize:12,instructions:words}),selector,warm:labels.get("warm")!};
}

it("selects the dominated step when the hot packet is copied behind the first selector",()=>{
  const {chunk,selector,warm}=sample();
  const original=decode(chunk).module.prototypes[0]!;
  const result=shareTypedNumericFrontiers(original);
  expect(result.instructions.find(i=>i.pc===selector)).toMatchObject({opcode:O.JUMP,jumpTarget:warm});
  expect([...original.code].flatMap((word,pc)=>word===result.code[pc]?[]:[pc])).toEqual([selector]);
  const out=nativeChildOutput(chunk,`
    for _, flag in {false,true} do
      local input=setmetatable({}, {__index=function(_,k) print("read",k); return k*10 end})
      local function observe(v) print("observe",v) end
      run(flag,input,2,observe,false)
      run(flag,input,0,observe,false)
      run(flag,input,2,observe,true)
    end
  `);
  if(out!==undefined)expect(out).toBe("read\t1\nobserve\t10\nread\t2\nobserve\t20\nobserve\t1\nobserve\t2\n".repeat(2));
});

it("does not equate an observable lookup with a different key",()=>{
  const original=decode(sample(true).chunk).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(original)).toBe(original);
});
