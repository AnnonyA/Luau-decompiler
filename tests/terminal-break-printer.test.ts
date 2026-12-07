import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Expression,type Statement} from '../src/ast/Ast.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';

it('prints a nonfinal break in a lexical block without changing its target',async()=>{
 const call=(name:string,args:Expression[]=[]):Statement=>({
  kind:'expression-stmt',expression:{kind:'call',callee:ident(name),args,open:false},
 });
 const source=printLuau(chunk([
  {kind:'repeat',body:block([
   {kind:'break'},call('unreachable'),
   {kind:'local',names:['afterBreak'],values:[lit(true)]},
  ]),test:ident('afterBreak')},
  {kind:'while',test:lit(true),body:block([{kind:'break'}])},
  call('print',[lit('ok')]),
 ]));
 expect(source).toContain('do break end\n');
 expect(source).toContain('until afterBreak');
 expect(source).toMatch(/while true do\n\s+break\nend/);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(vm){
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-terminal-break-');
  try{
   const file=dir+'/case.luau';writeFileSync(file,source);
   expect(execFileSync(vm,[file],{encoding:'utf8',timeout:5000})).toBe('ok\n');
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
