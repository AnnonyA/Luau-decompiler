import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-root-lifetimes/'+name,import.meta.url));
const rebuild=(name:string)=>{
  const result=decompile(read(name+'.luauc'));
  if(!result.ok)throw new Error(result.error);
  return result;
};
it('releases completed native root groups but leaves real crossing bindings visible',()=>{
  for(const line of read('sha256.txt').toString().trim().split('\n')){
    const [sum,file]=line.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(sum);
  }
  expect(rebuild('independent').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(2);
  expect(rebuild('spanning').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(0);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves call order, nils, and separate escaped capture cells at each scope boundary',()=>{
  const tmp=mkdtempSync(join(tmpdir(),'luvex-native-root-lifetimes-'));
  try {
    const filename=join(tmp,'test.luau');
    const run=(source:string)=>{
      writeFileSync(filename,`
local result={}
local calls={}
local env=setmetatable({}, {__index=getfenv()})
env.make=function(x)
    table.insert(calls,x)
    if x % 100 == 6 then return nil end
    return x
end
env.emit=function(phase, ...)
    local packed=table.pack(...)
    result[phase]=packed[packed.n]
    print(phase, packed.n, packed[4], packed[6], packed[11])
end
local launch=assert(loadstring(${JSON.stringify(source)}))
setfenv(launch,env)()
print(result[1](10),result[2](20),result[1](1),result[3](-5))
print(table.concat(calls,","))
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O2',filename],{encoding:'utf8',timeout:10000});
    };
    for(const mode of ['independent','spanning']){
      const original=run(read(mode+'.luau').toString());
      expect(original).toContain('114\t224\t115\t299\n');
      expect(run(rebuild(mode).source)).toBe(original);
    }
  } finally {rmSync(tmp,{recursive:true,force:true});}
});
