import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {abc,compile,Opcode,proto,strings} from './helpers.ts';

function program(c:number,version:number){
  return compile(proto({maxStackSize:3,isVararg:true,
    constants:[...strings(...Array.from({length:c},(_,i)=>`legacy${i}`)),{kind:'number',value:3}],
    instructions:[abc(Opcode.PREPVARARGS,0),abc(Opcode.GETVARARGS,0,2),
      abc(Opcode.POWK,1,0,c),abc(Opcode.RETURN,1,2)],
  }),version);
}
it('keeps saturated native power in a bounded local constant pool',()=>{
  for(const [slot,version,helper] of [[255,6,true],[254,6,false],[255,9,false]] as const){
    const r=decompile(program(slot,version));
    if(!r.ok)throw new Error(r.error);
    expect(/local function power\b/.test(r.source)).toBe(helper);
  }
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves numeric rounding and invokes a late __pow only once',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-legacy-power-'));
  try {
    const r=decompile(program(255,6));
    if(!r.ok)throw new Error(r.error);
    const f=join(dir,'proof.luau');
    writeFileSync(f,`local fn = assert(loadstring(${JSON.stringify(r.source)}))
local base = 1e-7
assert(fn(base) == (base * base) * base)
local seen = 0
local obj
obj = setmetatable({}, {__pow=function(a,b)
    seen += 1
    assert(a == obj and b == 3)
    return "overload"
end})
assert(fn(obj) == "overload" and seen == 1)
print("matched")`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O1',f],{encoding:'utf8',timeout:6000}).trim()).toBe('matched');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
