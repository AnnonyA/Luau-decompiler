import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-debug-numeric-terminal-body/'+name,import.meta.url));
const rebuild=()=>{
 const r=decompile(read('returns.luauc'));
 if(!r.ok)throw new Error(r.error);
 return r.source;
};

it('recovers the terminal numeric body from the authentic g2 prep and unreachable step packet',()=>{
  expect(createHash('sha256').update(read('returns.luauc')).digest('hex')).toBe(read('sha256.txt').toString().split('  ')[0]);
  expect(rebuild()).toMatch(/for \w+ = 1, limit do\s+return "number " \.\. n \* 2, nil, n/);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps full return packs, a genuine zero-trip route, and a second conditional arm',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-debug-numeric-terminal-'));
  try{
    const file=join(dir,'probe.luau');
    const run=(s:string)=>{
      writeFileSync(file,`
local f=assert(loadstring(${JSON.stringify(s)}))()
local function check(source,limit)
  local packet=table.pack(pcall(f,source,limit))
  if packet[1] then print(packet.n,table.unpack(packet,2,packet.n))
  else print(packet.n,(tostring(packet[2]):gsub("^.-:%d+: ",""))) end
end
check("21",2)
check("21",0)
check("hello",2)
check("21",{})
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O1',file],{encoding:'utf8',timeout:6000});
    };
    const expected=run(read('returns.luau').toString());
    expect(expected).toContain('4\tnumber 42\tnil\t21\n1\n4\tword hello\tnil\t3\n');
    expect(run(rebuild())).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
