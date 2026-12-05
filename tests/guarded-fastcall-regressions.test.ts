import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {analyzePrototype} from '../src/reconstruct/Reconstructor.ts';
import {Opcode} from '../src/decode/Opcode.ts';
import {analyzeBindings} from '../src/analysis/Bindings.ts';
import type {Expression} from '../src/ast/Ast.ts';
const bytes=(name:string,level:number)=>readFileSync(new URL(`fixtures/rewrites/${name}-O${level}.luauc`,import.meta.url));
it.each([0,1,2])('keeps both periodic-task guard edges inside the loop at O%i',level=>{
 const result=decompile(bytes('guarded-polling',level),{opcodeEncoding:'official'});
 expect(result.ok).toBe(true);if(!result.ok)throw Error(result.error);
 expect(result.source).toContain('while true do');expect(result.source).not.toMatch(/\bbreak\b/);
 const periodic=result.module.prototypes.find(p=>p.constants.some(k=>k.kind==='string' && k.value==='yield'))!;
 const ir=analyzePrototype(periodic);
 const loop=ir.loops.find(l=>ir.cfg.blocks[l.header]!.startPc===0)!;
 expect(loop).toBeDefined();
 // O0 retains LOADB true + a syntactic exit edge; optimized headers instead
 // branch only within the loop and must not be interpreted as exit tests.
 if(level>0)expect(loop.kind).toBe('infinite');
});
it('does not discard and then repeat arguments consumed by generic FASTCALL',()=>{
 const result=decompile(bytes('fastcall-observations',1),{opcodeEncoding:'official',recoverInlinedFunctions:false});
 expect(result.ok).toBe(true);if(!result.ok)throw Error(result.error);
 expect(result.module.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.FASTCALL))).toBe(true);
 // Three min operations in combined plus the one variadic minimum.
 expect(result.source.match(/math\.min\(/g)).toHaveLength(4);
 const {bindings}=analyzeBindings(result.ast.body);
 const observe=bindings.find(b=>b.declaration.kind==='function-decl'&&b.name==='observe')!;
 expect(observe).toBeDefined();
 expect(observe.reads.some(r=>r.statement.kind==='return'&&r.statement.values[0]===r.node)).toBe(true);
 const localAlias=bindings.find(b=>b.declaration.kind==='local'&&
   observe.reads.some(r=>r.statement===b.declaration&&b.declaration.kind==='local'&&b.declaration.values[0]===r.node));
 const candidates=new Set((localAlias??observe).reads.map(r=>r.node));
 const pending:unknown[]=[result.ast.body];
 let calls=0;
 while(pending.length){
    const v=pending.pop();
    if(!v||typeof v!=='object')continue;
    const e=v as Expression;
    if(e.kind==='call'){
      let c=e.callee;
      while(c.kind==='paren')c=c.expression;
      if(c.kind==='identifier'&&candidates.has(c))calls++;
    }
    pending.push(...Object.values(v));
 }
 expect(calls).toBe(8);
 if(localAlias){
    // Consolidating fences is valid only on a private alias. The original
    // function object is still returned, and none of its captures becomes
    // writable. The alias must keep the calls out of the optimizer.
    expect(observe.writes).toHaveLength(0);
    expect(localAlias.captured).toBe(false);
    expect(result.source).toContain(localAlias.name+' = '+localAlias.name);
 }else expect(result.source.match(/\(true and observe\)\(/g)).toHaveLength(8);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),'luvex-fastcall-order-')),file=join(dir,'test.luau');
 try {
   const original=readFileSync(new URL('fixtures/rewrites/fastcall-observations.luau',import.meta.url),'utf8');
   const run=(source:string,opt:string)=>{
     writeFileSync(file,`
local f=assert(loadstring(${JSON.stringify(source)}))
for _,value in {"-2","7","not-a-number"} do
  local observed=f(value)
  print(debug.info(observed,"n"))
end
`);
     return execFileSync(vm,[opt,file],{encoding:'utf8',timeout:7000});
   };
   const expected=run(original,'-O1');
   expect(expected).toContain('8\t7,8,5,10,7,8,5,10');
   for(const opt of ['-O0','-O1','-O2'])expect(run(result.source,opt)).toBe(expected);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it.each([0,1,2])('evaluates each generic/numeric loop input exactly once at O%i',level=>{
 const result=decompile(bytes('loop-input-observations',level),{opcodeEncoding:'official'});
 expect(result.ok).toBe(true);if(!result.ok)throw Error(result.error);
 for(const field of ['entries','first','last','step'])expect(result.source.match(new RegExp('\\.'+field+'\\b','g'))).toHaveLength(1);
});
