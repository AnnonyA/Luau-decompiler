import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {NameAllocator,parameterNames} from '../src/reconstruct/Naming.js';
const payload=(name:string)=>readFileSync(new URL(`./fixtures/native-vararg-entry/${name}`,import.meta.url));

it('pins all six native variadic entry inputs',()=>{
  for(const row of payload('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(payload(name!)).digest('hex')).toBe(sha);
  }
});

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])('keeps fixed formals and preserves vararg arity at %s',profile=>{
  const r=decompile(payload(profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile.endsWith('g2'))expect(r.source).toContain('collect(eventToken, optionalCallback, ...)');
  else expect(r.source).not.toContain('eventToken');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),'luvex-native-vararg-entry-'));
  try{
    const run=(body:string)=>{
      const f=join(d,'probe.luau');
      writeFileSync(f,`local function setup()\n${body}\nend
local out=table.pack(setup()("event",function() error("unused") end,"tail",nil,7,nil))
print(out.n,out[1],out[2],out[3],out[4],out[5],out[6])`);
      return execFileSync(vm,[f],{encoding:'utf8',timeout:5000});
    };
    const expected=run(payload('original.luau').toString());
    expect(expected).toBe('event\n6\tevent\tnil\ttail\tnil\t7\tnil\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it('rejects names that open after the native entry or compete for a formal slot',()=>{
  const p=decodeOnly(payload('O1g2.luauc'),{opcodeEncoding:'official'}).module.prototypes[0]!;
  const [label]=p.locals;
  expect(parameterNames(p,new NameAllocator())).toEqual(['eventToken','optionalCallback']);
  for(const locals of [[{...label!,startPc:2}],[{...label!,endPc:p.code.length-1}],[label!,{...label!,name:'unrelated'}]]){
    expect(parameterNames({...p,locals},new NameAllocator())[0]).not.toBe('eventToken');
  }
  expect(parameterNames({...p,isVararg:false},new NameAllocator())[0]).not.toBe('eventToken');
});
