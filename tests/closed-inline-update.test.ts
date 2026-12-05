import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {analyzeBindings} from '../src/analysis/Bindings.ts';
import {block, chunk, ident, lit, type Expression, type Statement} from '../src/ast/Ast.ts';
import {decompile} from '../src/decompile.ts';
import {closedNumericFormals} from '../src/reconstruct/ClosedNumericFormals.ts';
import {recoverInlineCalls} from '../src/reconstruct/InlineRecovery.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';

const fixture=(file:string)=>readFileSync(new URL('./fixtures/closed-inline-update/'+file,import.meta.url));
it('pins all inputs and source controls',()=>{
  for(const record of fixture('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=record.split('  ');
    expect(createHash('sha256').update(fixture(file!)).digest('hex')).toBe(hash);
  }
});

const calc=(callee:string,args:Expression[]):Extract<Expression,{kind:'call'}>=>({kind:'call',callee:ident(callee),args,open:false});
const call=(callee:string,args:Expression[]):Statement=>({kind:'expression-stmt',expression:calc(callee,args)});
function proved(...extras:Statement[]):string[]{
  const fn:Statement={kind:'function-decl',name:'shift',local:true,isVararg:false,params:['before','step'],body:block([
    {kind:'compound-assign',op:'+',target:ident('state'),value:ident('step')},
    {kind:'return',values:[ident('state')]},
  ])};
  const body=block([{kind:'local',names:['state'],values:[lit(0)]},fn,...extras]);
  const groups=new Map<object,ReturnType<typeof analyzeBindings>['bindings']>(), owners=new Map<object,ReturnType<typeof analyzeBindings>['bindings'][number]>();
  for(const b of analyzeBindings(body).bindings) {
    const group=groups.get(b.declaration)??[];
    group.push(b);groups.set(b.declaration,group);
    for(const ref of [...b.reads,...b.writes])owners.set(ref.node,b);
  }
  return [...closedNumericFormals(body,groups,owners,e=>e.kind==='literal'&&typeof e.value==='number',()=>true)].map(b=>b.name);
}
it('does not infer a typed value from a missing or pack-filled argument position',()=>{
  expect(proved(call('shift',[lit(2),lit(3)]))).toEqual(['before','step']);
  expect(proved(call('shift',[lit(2),{...calc('packet',[]),open:true}]))).toEqual(['before']);
  expect(proved(call('shift',[lit(2)]))).toEqual(['before']);
  expect(proved(call('shift',[lit(2),lit(3)]),call('shift',[lit(2),ident('unknown')]))).toEqual(['before']);
  expect(proved(call('shift',[lit(2),lit(3)]),{kind:'return',values:[ident('shift')]})).toEqual([]);
});

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])('recovers closed state without accepting an exported writer in %s',profile=>{
  for(const sample of ['closed','escaped']){
    const bytes=fixture(`${sample}-${profile}.luauc`);
    const out=decompile(bytes,{opcodeEncoding:'official'});
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    if(profile.startsWith('O2')) {
      if(sample==='closed'){
        for(const v of [2,3,4])expect(out.source).toContain(`shift(${v})`);
        const base=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
        if(!base.ok)throw Error(base.error);
        expect(base.source).not.toContain('shift(2)');
      }else{
        expect(out.source).not.toContain('shift(2)');
        expect(out.source).toContain('+= 2');
      }
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-closed-cell-'));
    try{
      const p=join(dir,'entry.luau');
      const run=(source:string)=>{
        writeFileSync(p,`
local r=table.pack(assert(loadstring(${JSON.stringify(source)}))())
assert(r[1]==6 and r[2]==10 and r[r.n]==nil)
print(r.n,r[1],r[2])
if r[3]~=nil then
  local witness={}
  local value=setmetatable({},{__add=function(initial) assert(initial==10) error(witness,0) end})
  local ok,err=pcall(r[3],value)
  assert(not ok and err==witness)
  print(r[3](5))
end
`);
        return execFileSync(vm,["-"+profile.slice(0,2),p],{encoding:'utf8',timeout:5000});
      };
      expect(run(out.source)).toBe(run(fixture(sample+'.luau').toString()));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});


function consume(callee:string,...args:Expression[]):string{
  const update=(value:Expression):Statement=>({kind:'compound-assign',op:'+',target:ident('state'),value});
  const ast=chunk([
    {kind:'local',names:['state'],values:[lit(0)]},
    {kind:'local',names:['sink'],values:[ident('print')]},
    {kind:'local',names:['before'],values:[ident('state')]},
    {kind:'function-decl',local:true,name:'shift',params:['step'],isVararg:false,line:1,
      body:block([update(ident('step')),{kind:'return',values:[ident('state')]}])},
    update(lit(4)),call(callee,args),
  ]);
  return printLuau(recoverInlineCalls(ast,new Set([1])));
}
it('joins a counter result only across inert callee and argument reads',()=>{
  const source=consume('sink',lit('after'),ident('before'),ident('state'));
  expect(source).toMatch(/sink\("after", before, \(shift\(4\)\)\)/);
  expect(source).not.toMatch(/\nshift\(4\)\n/);
  expect(consume('sink',calc('observe',[]),ident('state'))).toMatch(/\nshift\(4\)\nsink\(observe\(\), state\)/);
  expect(consume('dynamic',ident('state'))).toMatch(/\nshift\(4\)\ndynamic\(state\)/);
  const twice=consume('sink',ident('state'),ident('state'));
  expect(twice).toMatch(/sink\(shift\(4\), state\)/);
});
