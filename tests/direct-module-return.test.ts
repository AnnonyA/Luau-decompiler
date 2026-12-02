import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/direct-module-return/'+f,import.meta.url));

it('pins anonymous and named native module return shapes',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['inline','named'])('preserves exported function identity and arity for %s',stem=>{
  const r=decompile(read(stem+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(stem==='inline')expect(r.source).toContain('return { first = first, second = second }');
  else {
    expect(r.source).toContain('local Export = { first = first, second = second }');
    expect(r.source).toContain('return Export');
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-return-record-'));
  try{
    const run=(body:string)=>{
      const path=join(dir,'witness.luau');
      writeFileSync(path,`local function load()\n${body}\nend
local a,b=load(),load()
local pack=table.pack(a.first("payload",nil,7,nil))
print(a~=b,a.first~=a.second,b.first~=b.second,a.first==b.first)
print(pack.n,pack[1],pack[2],pack[3],pack[4],b.second())`);
      return execFileSync(vm,['-O0',path],{encoding:'utf8',timeout:5000});
    };
    const original=run(read(stem+'.luau').toString());
    expect(original).toContain('4\tpayload\tnil\t7\tnil\t42');
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['preallocated','captured'])('preserves the pre-existing closure and returned record for %s',stem=>{
  const r=decompile(read(stem+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('local function third(...)');
  expect(r.source).toContain('return { first = first, second = second, third = third }');
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-return-preallocated-'));
  try{
    const run=(body:string)=>{
      const path=join(dir,'witness.luau');
      writeFileSync(path,`local function load()\n${body}\nend
local a,b=load(),load()
local pack=table.pack(a.third("payload",nil,7,nil))
print(a~=b,a.third~=a.second,b.third~=b.second,a.third==b.third)
print(pack.n,pack[1],pack[2],pack[3],pack[4],b.first())`);
      return execFileSync(vm,['-O2',path],{encoding:'utf8',timeout:5000});
    };
    const original=run(read(stem+'.luau').toString());
    expect(original).toContain('4\tpayload\tnil\t7\tnil\ttrue');
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
