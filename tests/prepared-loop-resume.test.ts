import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {reconstructFunction} from "../src/reconstruct/Reconstructor.ts";
import {abc,ad,decode,Opcode as O,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

function sample(withTail = false) {
  const words:number[]=[], names=new Map<string,number>();
  const pending:[number,O,number,string][]=[];
  const label=(s:string)=>names.set(s,words.length);
  const branch=(op:O,a:number,dest:string,aux?:number)=>{
    pending.push([words.length,op,a,dest]);words.push(0);if(aux!==undefined)words.push(aux);
  };
  const call=(r:number,v:number)=>words.push(abc(O.MOVE,14,r),abc(O.MOVE,15,v),abc(O.CALL,14,2,1));
  // (op array, input array, branching flag, iteration callback, side callback)
  words.push(ad(O.LOADN,5,0),ad(O.LOADN,6,1),ad(O.LOADN,8,24),ad(O.LOADN,9,40));
  label("head");words.push(abc(O.ADD,5,5,6),abc(O.GETTABLE,7,0,5));
  branch(O.JUMPIF,2,"right");
  branch(O.JUMPIFNOTLE,7,"rest",8);
  branch(O.JUMPIFNOTEQ,7,"bad",8);
  label("prep");words.push(abc(O.LENGTH,10,1),ad(O.LOADN,11,1),ad(O.LOADN,12,1));
  branch(O.FORNPREP,10,withTail?"tail":"head");
  label("body");words.push(abc(O.GETTABLE,13,1,12));call(3,13);
  branch(O.FORNLOOP,10,"body");
  if(withTail){label("tail");call(4,7);}
  branch(O.JUMP,0,"head");
  label("right");branch(O.JUMPIFNOTLE,7,"rest",8);branch(O.JUMPIFNOTEQ,7,"bad",8);branch(O.JUMP,0,"prep");
  label("bad");call(4,7);branch(O.JUMP,0,"head");
  label("rest");branch(O.JUMPIFEQ,7,"return",9);call(4,7);branch(O.JUMPBACK,0,"head");
  label("return");words.push(abc(O.RETURN,5,2));
  for(const [pc,op,a,dest] of pending)words[pc]=ad(op,a,names.get(dest)!-pc-1);
  return proto({numParams:5,maxStackSize:17,instructions:words});
}

function reconstructed(bytes:ReturnType<typeof sample>) {
  const module=normalizeControlFlow(decode(bytes).module);
  return reconstructFunction(module,module.prototypes[module.mainProtoId]!).body;
}
function counts(value:unknown):number {
  if(!value||typeof value!=="object")return 0;
  if(Array.isArray(value))return value.slice(1).filter((s,i)=>s?.kind==="continue"&&value[i]?.kind==="numeric-for").length+
    value.reduce((n,c)=>n+counts(c),0);
  return Object.values(value).reduce<number>((n,c)=>n+counts(c),0);
}

it("records direct iteration resumption even at an arm's outer-header boundary",()=>{
  const bytes=sample();
  expect(counts(reconstructed(bytes))).toBeGreaterThan(0);
  const text=nativeChildOutput(bytes,`
    for _, gate in {true,false} do
      print("done",run({24,29,40},{3,4},gate,function(v) print("trip",v) end,function(v) print("side",v) end))
      print("zero",run({24,40},{},gate,function(v) print("trip",v) end,function(v) print("side",v) end))
    end
  `);
  if(text!==undefined)expect(text).toBe("trip\t3\ntrip\t4\nside\t29\ndone\t3\nzero\t2\n".repeat(2));
});

it("still runs effectful exhaustion work, including for zero trips",()=>{
  const bytes=sample(true);
  const text=nativeChildOutput(bytes,`
    print(run({24,40},{3,4},false,function(v) print("trip",v) end,function(v) print("tail",v) end))
    print(run({24,40},{},true,function(v) print("trip",v) end,function(v) print("tail",v) end))
  `);
  if(text!==undefined)expect(text).toBe("trip\t3\ntrip\t4\ntail\t24\n2\ntail\t24\n2\n");
});
