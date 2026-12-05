import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Expression,type Statement} from '../src/ast/Ast.ts';
import {decompile} from '../src/decompile.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';
import {recoverInlineCalls} from '../src/reconstruct/InlineRecovery.ts';

const add=(a:Expression,b:Expression):Expression=>({kind:'binary',op:'+',left:a,right:b});
const call=(callee:Expression,args:Expression[]=[]):Expression=>({kind:'call',callee,args,open:false});
const update=(x:Expression):Statement=>({kind:'compound-assign',target:ident('state'),op:'+',value:x});
function input(arg:Expression=lit(5),numericAlternate=true,extras:Statement[]=[]){
  return chunk([
    {kind:'function-decl',local:true,name:'compute',params:['state'],isVararg:false,line:1,body:block([
      {kind:'function-decl',local:true,name:'step',params:['delta'],isVararg:false,line:2,body:block([
        update(ident('delta')),{kind:'return',values:[ident('state')]},
      ])},
      {kind:'assign',targets:[ident('state')],values:[{kind:'if-expr',test:call(ident('observe')),
        consequent:add(ident('state'),lit(1)),branches:[],alternate:numericAlternate?add(ident('state'),lit(-1)):ident('unknown')}]},
      update(lit(3)),
      {kind:'return',values:[ident('state')]},
    ])},
    {kind:'local',names:['answer'],values:[call({kind:'paren',expression:{
      kind:'binary',op:'and',left:lit(true),right:ident('compute'),
    }},[arg])]},
    ...extras,
    {kind:'expression-stmt',expression:call(ident('print'),[ident('answer')])},
  ]);
}
it('proves a live entry slot and all numeric result arms without moving the predicate',()=>{
  const base=input(),lifted=recoverInlineCalls(base,new Set([2]));
  const before=printLuau(base),after=printLuau(lifted);
  expect(before).toMatch(/state \+= 3/);
  expect(after).toMatch(/if observe\(\) then state \+ 1 else state \+ -1\s+step\(3\)/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-live-numeric-entry-'));
  try{
    const filename=join(dir,'control.luau');
    function run(source:string){
      writeFileSync(filename,`local function observe() print("condition") return false end\n${source}`);
      return execFileSync(vm!,['-O0',filename],{encoding:'utf8',timeout:5000});
    }
    expect(run(after)).toBe(run(before));
    expect(run(after)).toBe('condition\n7\n');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('declines if a live caller, result arm, or alias can introduce another type',()=>{
  const cases=[
    input(ident('externalValue')),
    input(lit(5),false),
    input(lit(5),true,[{kind:'local',names:['alternate'],values:[ident('compute')]}]),
    input(lit(5),true,[{kind:'expression-stmt',expression:call(ident('compute'),[lit('external')])}]),
    input({kind:'call',callee:ident('pack'),args:[],open:true}),
  ];
  for(const source of cases)
    expect(printLuau(recoverInlineCalls(source,new Set([2])))).not.toContain('step(3)');
});

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/numeric-inline-entry-flow/${file}`,import.meta.url));
it('pins the native conditional and compiled profiles',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sum,file]=row.split('  ');
    expect(createHash('sha256').update(fixture(file!)).digest('hex')).toBe(sum);
  }
});
it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'keeps native predicate effects before the recovered numeric update in %s',profile=>{
    const bytes=fixture(`conditional-state-${profile}.luauc`);
    const r=decompile(bytes,{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')) {
      expect(r.source).toContain('step(2)');
      const before=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
      if(!before.ok)throw Error(before.error);
      expect(before.source).not.toContain('step(2)');
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const d=mkdtempSync(join(tmpdir(),'luvex-conditional-flow-'));
    try{
      const f=join(d,'test.luau');
      writeFileSync(f,r.source);
      expect(execFileSync(vm,['-O0',f],{encoding:'utf8',timeout:5000})).toBe('7\tcondition\n');
    }finally{rmSync(d,{recursive:true,force:true});}
  },
);
