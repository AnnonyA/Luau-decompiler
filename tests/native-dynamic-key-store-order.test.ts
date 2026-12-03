import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-dynamic-key-store-order/'+name,import.meta.url));
function rebuild(){
  const r=decompile(read('fixed.luauc'));
  if(!r.ok)throw new Error(r.error);
  return r.source;
}
it('emits the first potentially throwing store before evaluating another field',()=>{
  expect(createHash('sha256').update(read('fixed.luauc')).digest('hex')).toBe(read('sha256.txt').toString().split('  ')[0]);
  const source=rebuild();
  const write=source.search(/\w+\[key\] =/);
  expect(write).toBeGreaterThanOrEqual(0);
  expect(write).toBeLessThan(source.indexOf('key .. "2"'));
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves nil and NaN errors, and valid computed keys retain values and effect order',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-key-store-order-'));
  try{
    const path=join(dir,'probe.luau');
    const run=(source:string)=>{
      writeFileSync(path,`
local build=assert(loadstring(${JSON.stringify(source)}))()
local function probe(value)
  local order={}
  local function record(text) table.insert(order,text); return text end
  local ok,r=pcall(build,value,record)
  if ok then print(ok,r.begin,r[value],r[value.."2"],r[1],table.concat(order,","))
  else print(ok,(string.gsub(r,"^.-:%d+: ","")),table.concat(order,",")) end
end
probe(nil)
probe(0/0)
probe("k")
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',path],{encoding:'utf8',timeout:6000});
    };
    const original=run(read('fixed.luau').toString());
    expect(original).toContain('table index is nil\tbegin,first\n');
    expect(original).toContain('table index is NaN\tbegin,first\n');
    expect(run(rebuild())).toBe(original);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('does not group a lookup-key store across a later runtime field',()=>{
  const file='lookup-then-call.luauc';
  const expected=read('sha256.txt').toString().split('\n').find(line=>line.endsWith('  '+file))?.split('  ')[0];
  expect(createHash('sha256').update(read(file)).digest('hex')).toBe(expected);
  const result=decompile(read(file));
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-lookup-key-store-'));
  try {
    const path=join(dir,'probe.luau');
    const run=(source:string)=>{
      writeFileSync(path,`
local build=assert(loadstring(${JSON.stringify(source)}))()
for _,allow in {false,true} do
  local trace={}
  local keys=setmetatable({}, {__index=function(_,key)
    table.insert(trace,key)
    return allow and "key" or nil
  end})
  local ok,value=pcall(build,keys,function(label)
    table.insert(trace,label)
    return label
  end)
  if ok then print(value.key,value.later,table.concat(trace,","))
  else print((string.gsub(value,"^.-:%d+: ","")),table.concat(trace,",")) end
end
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',path],{encoding:'utf8',timeout:6000});
    };
    const original=run(read('lookup-then-call.luau').toString());
    expect(original).toBe('table index is nil\tFirst\nfirst\tlater\tFirst,later\n');
    expect(run(result.source)).toBe(original);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
