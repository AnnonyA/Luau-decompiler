import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {abc,ad,compile,Opcode,proto} from "./helpers.ts";

const mixed=proto({numParams:4,isVararg:true,instructions:[
  abc(Opcode.PREPVARARGS,4),
  abc(Opcode.NEWTABLE,4,1),0,
  ad(Opcode.JUMPIFNOT,0,2), // -> 6
  abc(Opcode.MOVE,5,1),
  ad(Opcode.JUMP,0,1), // -> 7
  abc(Opcode.MOVE,5,2),
  abc(Opcode.MOVE,6,3),
  abc(Opcode.CALL,6,1,2),
  abc(Opcode.SETTABLE,6,4,5),
  abc(Opcode.GETVARARGS,6,0),
  abc(Opcode.SETLIST,4,6,0),1,
  abc(Opcode.RETURN,4,2),
]});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps dynamic keyed writes and all open slots in one private constructor",()=>{
  const entry=proto({children:[mixed],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
  const result=decompile(compile(entry),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),"luvex-private-vararg-record-"));
  try{
    const script=join(dir,"run.luau");
    writeFileSync(script,"local run=(function()\n"+result.source+"\nend)()\n"+`
local function oracle(flag,a,b,tap,...)
   local k=if flag then a else b
   return {[k]=tap(), ...}
end
for _,fn in {oracle,run} do
  for i=1,4 do
    local key=if i==3 then 1 elseif i==4 then nil else "n"
    local calls=0
    local ok,value=pcall(fn,i~=2,key,"m",function() calls+=1;return 42 end,10,nil,30,nil)
    if ok then print(calls, value.n, value.m, table.unpack(value,1,4))
    else print(calls,ok) end
  end
end
`);
    const stdout=execFileSync(process.env.LUVEX_NATIVE_LUAU!,[script],{encoding:"utf8",timeout:10000});
    const lines=stdout.trimEnd().split("\n");
    expect(lines.slice(0,4)).toEqual(lines.slice(4));
    expect(lines.slice(0,4)).toEqual([
      "1\t42\tnil\t10\tnil\t30\tnil",
      "1\tnil\t42\t10\tnil\t30\tnil",
      "1\tnil\tnil\t10\tnil\t30\tnil",
      "1\tfalse",
    ]);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

function wideRecord(observe = false) {
  const words = [abc(Opcode.PREPVARARGS, 8), abc(Opcode.NEWTABLE, 8, 1), 0];
  for (let i = 0; i < 6; i++) {
    words.push(ad(Opcode.JUMPIFNOT, i, 3), abc(Opcode.MOVE, 9, 7),
      observe && i === 2 ? abc(Opcode.MOVE, 10, 8) : ad(Opcode.LOADN, 10, i + 1),
      abc(Opcode.CALL, 9, 2, 1));
  }
  words.push(abc(Opcode.MOVE, 9, 7), ad(Opcode.LOADN, 10, 99), abc(Opcode.CALL, 9, 2, 2),
    abc(Opcode.SETTABLE, 9, 8, 6), abc(Opcode.GETVARARGS, 9),
    abc(Opcode.SETLIST, 8, 9, 0), 1, abc(Opcode.RETURN, 8, 2));
  return proto({numParams: 8, maxStackSize: 11, isVararg: true, instructions: words});
}

it("keeps a keyed open vararg fill across several effectful diamonds, not an observed owner", async () => {
  const {nativeChildOutput} = await import("./native-child-output.ts");
  const positives = wideRecord(), observed = wideRecord(true);
  const render = (child: typeof positives) => {
    const result = decompile(compile(proto({children: [child],
      instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2)]})));
    if (!result.ok) throw Error(result.error);
    return result.source;
  };
  expect(render(positives)).toMatch(/\{\s*\[[^\]]+\]\s*=\s*[^,]+,\s*\.\.\.\s*\}/);
  expect(render(observed)).not.toMatch(/\{\s*\[[^\]]+\]\s*=\s*[^,]+,\s*\.\.\.\s*\}/);
  const out = nativeChildOutput(positives, `
local function tap(n) print(n); return n+1 end
local result=run(true,false,true,false,true,true,"n",tap,1,nil,3,nil)
print(result.n,table.unpack(result,1,4))
local empty=run(false,false,false,false,false,false,"n",tap)
print(empty.n,empty[1])
`);
  if (out !== undefined) expect(out).toBe("1\n3\n5\n6\n99\n100\t1\tnil\t3\tnil\n99\n100\tnil\n");
});
