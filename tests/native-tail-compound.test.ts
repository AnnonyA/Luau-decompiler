import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-tail-compound/'+name,import.meta.url));

it('pins every original native profile and its source',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each([...['update','shadow'].flatMap(kind=>['O0g2','O2g2','O2g1'].map(profile=>[kind,profile])),['direct','O2g1']])(
  'preserves one terminal multiply, including a real second lexical local, for %s %s',(kind,profile)=>{
    const r=decompile(read(kind+'-'+profile+'.luauc'),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile==='O2g1' && kind==='update')expect(r.source).toContain('seed *= data.factor');
    else if(profile==='O2g1')expect(r.source).not.toContain('*=');
    else if(kind==='update')expect(r.source).toContain('duration *= host.factor\n    return duration');
    else expect(r.source).toContain('local duration = duration * host.factor\n    return duration');
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),'luvex-tail-compound-'));
    try{
      const run=(body:string)=>{
        const path=join(dir,'witness.luau');
        writeFileSync(path,`local function load()
${body}
end
local run=load()
local function check(flag, fail)
    local trace, sentinel = {}, {}
    local mt = {__mul=function(a,b) trace[#trace+1]="multiply"; return a.value * b end}
    local host = setmetatable({}, {__index=function(_,key)
        trace[#trace+1]=key
        if fail and key=="factor" then error(sentinel) end
        if key=="factor" then return 7 end
        return setmetatable({value=if key=="seed" then 4 else 9},mt)
    end})
    local ok, value=pcall(run, flag, host)
    print(ok, if ok then value else value==sentinel, table.concat(trace,","))
end
check(false,false)
check(true,false)
check(false,true)
`);
        return execFileSync(vm,['-O0',path],{encoding:'utf8',timeout:5000});
      };
      const original=run(read(kind+'.luau').toString());
      expect(original.trim().split('\n')).toEqual([
        'true\t28\tseed,factor,multiply', 'true\t63\tseed,alt,factor,multiply',
        'false\ttrue\tseed,factor'
      ]);
      expect(run(r.source)).toBe(original);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
);
