import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(name:string)=>readFileSync(new URL('./fixtures/written-local-types/'+name,import.meta.url));

it('pins both native profiles and source',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g2','O2g2'])('does not claim an initial number is the type of a mutable captured cell in %s',profile=>{
  const r=decompile(read('reassignment-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('local current = 4');
  expect(r.source).not.toContain('current: number');
  expect(r.source).toContain('local stable: boolean = false');
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-written-type-'));
  try{
    const run=(body:string)=>{
      const f=join(dir,'witness.luau');
      writeFileSync(f,`local function load()
${body}
end
local observed=load()
local sentinel={}
local function check(flag, value, expected, stable)
    local result=table.pack(observed(flag,value))
    print(result.n, result[1]==expected, result[2]==nil, result[3]==stable, result[4]==nil)
end
check(false,nil,4,false)
check(true,sentinel,sentinel,true)
check(false,nil,sentinel,true)
check(true,nil,nil,true)
`);
      return execFileSync(vm,['-O2',f],{encoding:'utf8',timeout:5000});
    };
    const result=run(r.source);
    expect(result).toBe(run(read('reassignment.luau').toString()));
    expect(result.trim().split('\n')).toEqual(Array(4).fill('4\ttrue\ttrue\ttrue\ttrue'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O0g2','O2g2'])('keeps optional property reads implicit without altering lookup or service annotations in %s',profile=>{
  const r=decompile(read('property-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('local Players: Players = game:GetService("Players")');
  expect(r.source).toContain('local parent = Players.Parent');
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-property-type-'));
  try{
    const run=(body:string)=>{
      const f=join(dir,'witness.luau');
      writeFileSync(f,`local function observe(withParent)
    local events={}
    local sentinel={}
    local players=setmetatable({},{__index=function(_,name)
        events[#events+1]=name
        return if withParent then sentinel else nil
    end})
    local game={GetService=function(_,name)
        events[#events+1]=name
        return players
    end}
    local packed=table.pack((function()
${body}
    end)())
    local expected=if withParent then sentinel else nil
    print(packed.n,packed[1]==expected,packed[2]==nil,packed[3]==expected,packed[4]==nil,table.concat(events,","))
end
observe(true)
observe(false)
`);
      return execFileSync(vm,['-O2',f],{encoding:'utf8',timeout:5000});
    };
    const result=run(r.source);
    expect(result).toBe(run(read('property.luau').toString()));
    expect(result.trim().split('\n')).toEqual(Array(2).fill('4\ttrue\ttrue\ttrue\ttrue\tPlayers,Parent'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
