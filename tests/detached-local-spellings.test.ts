import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';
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
it('does not treat a string as detached if its debug record names another register',()=>{
  const result=decompile(files('orphan-role-x5.luauc'),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.source).toMatch(/local playersList =/);
  expect(result.source).not.toMatch(/local players_list =/);
});
it.each([
  ['orphan-role-x3.luauc','original.luau','players_list','PlayersList'],
  ['roster_cards-x5.luauc','roster_cards.luau','roster_cards','RosterCards'],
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
