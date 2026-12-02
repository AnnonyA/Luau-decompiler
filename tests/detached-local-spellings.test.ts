import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decodeOnly,decompile} from '../src/decompile.js';
import {block,chunk,ident,lit} from '../src/ast/Ast.js';
import {recoverDetachedLocalSpellings} from '../src/reconstruct/DetachedLocalSpellings.js';
import type {BytecodeModule} from '../src/decode/Prototype.js';

const files=(name:string)=>readFileSync(new URL(`./fixtures/detached-local-spelling/${name}`,import.meta.url));
const module=(...strings:string[]):BytecodeModule=>({version:14,typesVersion:3,strings,userdataTypes:[],prototypes:[],mainProtoId:0});
const candidate=(name:string,sourceType?:string)=>chunk([
  {kind:'local',names:['playersList'],values:[{kind:'property',object:ident('source'),name:'PlayersList'}],
    types:sourceType?[sourceType]:undefined},
  {kind:'return',values:[ident('playersList'),lit(name)]},
]);
it('pins true transformation-level fixtures, without using original source in the engine',()=>{
  for(const line of files('sha256.txt').toString().trim().split('\n')){
    const [hash,name]=line.split('  ');
    expect(createHash('sha256').update(files(name!)).digest('hex')).toBe(hash);
  }
});
it('rejects ambiguous spelling, irrelevant names, lexical conflicts and type references',()=>{
  const input=candidate('unrelated');
  const result=recoverDetachedLocalSpellings(input,module('players_list'));
  const local=result.body.statements[0];
  expect(local?.kind==='local'&&local.names).toEqual(['players_list']);
  expect(recoverDetachedLocalSpellings(input,module('players_list','PLAYERS_LIST'))).toBe(input);
  expect(recoverDetachedLocalSpellings(input,module('other_name'))).toBe(input);
  const conflicting=structuredClone(input);
  conflicting.body.statements.unshift({kind:'local',names:['players_list'],values:[lit(1)]});
  expect(recoverDetachedLocalSpellings(conflicting,module('players_list'))).toBe(conflicting);
  const typed=candidate('unrelated','typeof(playersList)');
  expect(recoverDetachedLocalSpellings(typed,module('players_list'))).toBe(typed);
  const scoped=chunk([{kind:'function-decl',local:true,name:'f',params:['players_list'],isVararg:false,body:block(input.body.statements)}]);
  expect(recoverDetachedLocalSpellings(scoped,module('players_list'))).toBe(scoped);
});
it.each([
  ['orphan-role-x3.luauc','original.luau','players_list','PlayersList'],
  ['roster_cards-x5.luauc','roster_cards.luau','roster_cards','RosterCards'],
  ['orphan-role-x5.luauc','original.luau','players_list','PlayersList'],
])('restores a corroborated debug spelling from %s without changing identity',(input,original,name,key)=>{
  const result=decompile(files(input),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toContain(`local ${name} =`);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-local-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nlocal rows={7,9}\nprint(f({${key}=rows}) == rows)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files(original).toString());
    expect(expected).toBe('7\t2\ntrue\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('renames separate fixed-width parallel field bindings without swapping them',()=>{
  const original=chunk([
    {kind:'local',names:['localLeft','localRight'],values:[
      {kind:'property',object:ident('source'),name:'LocalLeft'},
      {kind:'property',object:ident('source'),name:'LocalRight'},
    ]},
    {kind:'return',values:[ident('localRight'),ident('localLeft')]},
  ]);
  const result=recoverDetachedLocalSpellings(original,module('local_left','local_right'));
  const [decl,exit]=result.body.statements;
  expect(decl?.kind==='local'&&decl.names).toEqual(['local_left','local_right']);
  expect(exit?.kind==='return'&&exit.values).toEqual([ident('local_right'),ident('local_left')]);
  const open=structuredClone(original), first=open.body.statements[0];
  if(first?.kind!=='local')throw Error('fixture');
  first.values=[{kind:'call',callee:ident('source'),args:[],open:true}];
  expect(recoverDetachedLocalSpellings(open,module('local_left','local_right'))).toBe(open);
});


it('does not reassign a valid debug spelling on a register that participates in bytecode',()=>{
  const ast=candidate('unrelated');
  const raw=decodeOnly(files('orphan-role-x5.luauc'),{opcodeEncoding:'official'}).module;
  const p=raw.prototypes[0]!;
  const live=p.instructions.find(i=>i.defs.length>0)!;
  p.locals.push({name:'players_list',register:live.defs[0]!,startPc:live.pc,endPc:live.pc+live.width});
  expect(recoverDetachedLocalSpellings(ast,raw)).toBe(ast);
});

it('does not infer a numeric induction spelling from a detached string alone',()=>{
  const induction=():Extract<import('../src/ast/Ast.js').Statement,{kind:'numeric-for'}>=>({
    kind:'numeric-for',name:'index',start:lit(1),stop:lit(3),
    body:block([{kind:'expression-stmt',expression:{kind:'call',callee:ident('print'),args:[ident('index')],open:false}}]),
  });
  const ast=chunk([induction()]);
  expect(recoverDetachedLocalSpellings(ast,module('i'))).toBe(ast);
  expect(recoverDetachedLocalSpellings(ast,module('i','idx'))).toBe(ast);
  const sibling=chunk([induction(),induction()]);
  expect(recoverDetachedLocalSpellings(sibling,module('i'))).toBe(sibling);
  const global=chunk([induction(),{kind:'return',values:[ident('i')]}]);
  expect(recoverDetachedLocalSpellings(global,module('i'))).toBe(global);
});

it.each(['native','x3','x5'])('keeps numeric-loop behavior at %s without guessing from detached spellings',(profile)=>{
  const r=decompile(files(`one-induction-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile==='native')expect(r.module.prototypes.some(p=>p.locals.some(l=>l.name==='i'))).toBe(true);
  else expect(r.source).toMatch(/for index =/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-induction-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf(4)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('one-induction.luau').toString());
    expect(expected).toBe('30\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('corroborates short key/value names only for scoped stock iterators',()=>{
  const build=(builtin:boolean)=>chunk([
    ...(builtin?[]:[{kind:'local' as const,names:['pairs'],values:[ident('custom')]}]),
    {kind:'generic-for',names:['key','value'],iterators:[{kind:'call',callee:ident('pairs'),args:[ident('items')],open:false}],
      body:block([{kind:'expression-stmt',expression:{kind:'call',callee:ident('print'),args:[ident('value'),ident('key')],open:false}}])},
  ]);
  const r=recoverDetachedLocalSpellings(build(true),module('k','v'));
  const loop=r.body.statements[0];
  expect(loop?.kind==='generic-for'&&loop.names).toEqual(['k','v']);
  expect(loop?.kind==='generic-for'&&loop.body.statements[0]).toMatchObject({expression:{args:[ident('v'),ident('k')]}});
  const shadowed=build(false);
  expect(recoverDetachedLocalSpellings(shadowed,module('k','v'))).toBe(shadowed);
});

it.each(['O1g2+x3','O2g2+x5'])('recovers genuine iterator spellings at %s without swapping output roles',(profile)=>{
  const result=decompile(files(`paired-iterator-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/for k, v in pairs\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-iterator-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf({hello=7, hi=9})\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('paired-iterator.luau').toString());
    expect(expected).toBe('23\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('recovers only an unambiguous additive loop accumulator from a detached spelling',()=>{
  const sum=(op:'+'|'-')=>chunk([
    {kind:'local',names:['total'],values:[lit(0)]},
    {kind:'numeric-for',name:'index',start:lit(1),stop:lit(3),
      body:block([{kind:'compound-assign',target:ident('total'),op,value:ident('index')}])},
    {kind:'return',values:[ident('total')]},
  ]);
  const ast=sum('+'), fixed=recoverDetachedLocalSpellings(ast,module('acc'));
  const [decl,loop,exit]=fixed.body.statements;
  expect(decl?.kind==='local'&&decl.names).toEqual(['acc']);
  expect(loop?.kind==='numeric-for'&&loop.body.statements[0]).toMatchObject({target:ident('acc')});
  expect(exit?.kind==='return'&&exit.values).toEqual([ident('acc')]);
  expect(recoverDetachedLocalSpellings(ast,module('acc','sum'))).toBe(ast);
  const different=sum('-');
  expect(recoverDetachedLocalSpellings(different,module('acc'))).toBe(different);
});

it.each(['O1g2+x3','O2g2+x5'])('recovers the original additive binding at %s and preserves its writes',(profile)=>{
  const result=decompile(files(`additive-accumulator-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local acc(?:: number)? = 0/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-accumulator-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf(6)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('additive-accumulator.luau').toString());
    expect(expected).toBe('42\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('corroborates qualified alias spellings only on an unshadowed field path',()=>{
  const init={kind:'property' as const,name:'insert',object:ident('table')};
  const decl={kind:'local' as const,names:['insert'],values:[init]};
  const exit={kind:'return' as const,values:[ident('insert'),lit(null)]};
  const root=chunk([decl,exit]);
  const result=recoverDetachedLocalSpellings(root,module('table_insert'));
  expect(result.body.statements[0]).toMatchObject({names:['table_insert']});
  expect(result.body.statements[1]).toMatchObject({values:[ident('table_insert'),lit(null)]});
  expect(recoverDetachedLocalSpellings(root,module('math_insert'))).toBe(root);
  const shadow=chunk([{kind:'local',names:['table'],values:[ident('userTable')]},decl,exit]);
  expect(recoverDetachedLocalSpellings(shadow,module('table_insert'))).toBe(shadow);
  const replaced=chunk([{kind:'assign',targets:[ident('table')],values:[ident('userTable')]},decl,exit]);
  expect(recoverDetachedLocalSpellings(replaced,module('table_insert'))).toBe(replaced);
  const ambiguous=chunk([{...decl,names:['tmp']},{...exit,values:[ident('tmp')]}]);
  expect(recoverDetachedLocalSpellings(ambiguous,module('table_insert','Insert'))).toBe(ambiguous);
});

it.each(['O1g2+x3','O2g2+x5'])('keeps the native qualified alias and return arity at %s',profile=>{
  const r=decompile(files('qualified-alias-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('local table_insert = table.insert');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-qualified-'));
  try{
    const run=(body:string)=>{
      const file=join(dir,'test.luau');
      writeFileSync(file,`local f=function(...)\n${body}\nend\nlocal r=table.pack(f())\nprint(r.n,r[1],r[2],r[3])`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('qualified-alias.luau').toString());
    expect(expected).toBe('3\tinitial\tnil\tnext\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('does not lend an orphan scalar name to an unrelated loop at %s',profile=>{
  const r=decompile(files('induction-cross-owner-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/for index\s*=/);
  if(profile==='O1g2+x3'){
    expect(r.module.strings).toEqual(expect.arrayContaining(['i','step']));
    expect(r.module.prototypes.every(p=>p.locals.length===0)).toBe(true);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-cross-owner-'));
  try{
    const run=(body:string)=>{
      const file=join(dir,'test.luau');
      writeFileSync(file,`local function f(...)\n${body}\nend
local scalar=f(3)
print("scalar", scalar(-4))`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('induction-cross-owner.luau').toString());
    expect(expected).toBe('18\n4\nscalar\t4\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('rejects a detached scalar label from the same prototype at %s',profile=>{
  const input=files('induction-same-proto-'+profile+'.luauc');
  const r=decompile(input,{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.module.prototypes).toHaveLength(1);
  expect(r.module.strings).toEqual(expect.arrayContaining(['i','step']));
  expect(r.source).toMatch(/for index\s*=/);
});
