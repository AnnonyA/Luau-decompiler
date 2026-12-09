import {expect,it} from "vitest";
import {abc,ad,Opcode,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

const produce=(open:boolean,fixedResult:boolean)=>proto({numParams:5,maxStackSize:9,instructions:[
  abc(Opcode.MOVE,5,2),
  abc(Opcode.MOVE,6,1),
  abc(Opcode.MOVE,7,3),
  abc(Opcode.GETTABLE,8,0,4), // observe the guard through __index
  ad(Opcode.JUMPIF,8,2),
  abc(Opcode.CALL,6,2,fixedResult?2:0),
  ad(Opcode.JUMP,0,1),
  abc(Opcode.CALL,6,2,fixedResult?2:0),
  abc(Opcode.CALL,5,open?0:2,2),
  abc(Opcode.RETURN,5,2),
]});

it.each([[true,false],[false,false],[false,true]])("keeps exact argument arity across a direct producer diamond (open input=%s, fixed output=%s)",(open,fixedResult)=>{
  const out=nativeChildOutput(produce(open,fixedResult),`
local function produce(n)
  print("producer", n)
  if n==0 then return end
  return n,nil,n+2,nil
end
local function consume(...)
  print("consumer",select("#",...),...)
  return "kept","dropped"
end
for _,flag in {false,true} do
  local guard=setmetatable({}, {__index=function(_,key) print("guard",key); return flag end})
  for _,n in {0,9} do
    local result=table.pack(run(guard,produce,consume,n,"field"))
    print("return",result.n,result[1])
  end
end
`);
  if(out===undefined)return;
  const zero=open?"consumer\t0\n":"consumer\t1\tnil\n";
  const four=open?"consumer\t4\t9\tnil\t11\tnil\n":"consumer\t1\t9\n";
  const round=`guard\tfield\nproducer\t0\n${zero}return\t1\tkept\nguard\tfield\nproducer\t9\n${four}return\t1\tkept\n`;
  expect(out).toBe(round.repeat(2));
});
