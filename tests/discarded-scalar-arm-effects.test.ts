import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {abc,ad,Opcode,proto,sourceOf} from './helpers.ts';

// Two arms select a scalar, but the value preceding its assignment also has
// to run. A discarded arithmetic result or lookup can call a metamethod.
function branch(op:Opcode){
  const inner=proto({numParams:3,maxStackSize:5,instructions:[
    ad(Opcode.JUMPIFNOT,0,3), abc(op,3,1,2), ad(Opcode.LOADN,4,17), ad(Opcode.JUMP,0,2),
    abc(op,3,2,1), ad(Opcode.LOADN,4,23), abc(Opcode.RETURN,4,2),
  ]});
  return sourceOf(proto({maxStackSize:2,children:[inner],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
}

it('does not drop the discarded operation when forming a value conditional',()=>{
  expect(branch(Opcode.IDIV)).toContain(' // ');
  expect(branch(Opcode.GETTABLE)).toMatch(/\w+\[\w+\]/);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('executes the selected metamethod once, preserving operand order and errors',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-branch-effects-'));
  try{
    const file=join(dir,'probe.luau');
    for(const [op,mm] of [[Opcode.IDIV,'__idiv'],[Opcode.GETTABLE,'__index']] as const){
      writeFileSync(file,`local run=(function()\n${branch(op)}\nend)()\nlocal count, bad = 0,false\nlocal mt={}\nlocal a=setmetatable({},mt)\nlocal b=setmetatable({},mt)\nlocal tag={}\nmt.${mm}=function(x,y) count+=1; print(x==a,y==b); if bad then error(tag) end; return 5 end\nprint(run(true,a,b),run(false,a,b),count)\nbad=true\nlocal ok,why=pcall(run,true,a,b)\nprint(ok,why==tag,count)\n`);
      for(const opt of ['-O0','-O1','-O2']){
        const result=execFileSync(process.env.LUVEX_NATIVE_LUAU!,[opt,file],{encoding:'utf8',timeout:7000});
        expect(result).toBe('true\ttrue\nfalse\tfalse\n17\t23\t2\ntrue\ttrue\nfalse\ttrue\t3\n');
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
