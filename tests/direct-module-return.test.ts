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

it.each(['effect-order-O0g1','effect-order-O2g2','effect-order-named-O2g1'])('preserves computed key order and error identity for %s',stem=>{
  const named=stem.includes('-named-');
  const r=decompile(read(stem+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(named){
    expect(r.source).toMatch(/local (\w+) = \{[^\n]+\}\nreturn \1\b/);
  }else expect(r.source).toContain('return { [mark("key", "computed")] = mark("value", 7), tail = mark("tail", 11) }');
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-return-effects-'));
  try{
    const run=(body:string)=>{
      const path=join(dir,'witness.luau');
      writeFileSync(path,`local function exercise(fail)
  local seen, sentinel = {}, {}
  local function mark(stage, value)
    seen[#seen+1] = stage
    if stage == fail then error(sentinel) end
    return value, "ignored"
  end
  local ok, result = pcall(function()
${body}
  end)
  print(ok, table.concat(seen, ","), if ok then result.computed == 7 and result.tail == 11 else result == sentinel)
end
exercise(nil)
exercise("key")
exercise("value")
exercise("tail")
`);
      return execFileSync(vm,['-O0',path],{encoding:'utf8',timeout:5000});
    };
    const original=run(read(named?'effect-order-named.luau':'effect-order.luau').toString());
    expect(original.trim().split('\n')).toEqual([
      'true\tkey,value,tail\ttrue', 'false\tkey\ttrue',
      'false\tkey,value\ttrue', 'false\tkey,value,tail\ttrue'
    ]);
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['single-field-O0g1','single-field-O2g2','single-field-named-O0g1','single-field-named-O2g2'])(
  'reconstructs a single native export without changing its field read for %s',stem=>{
    const named=stem.includes('-named-');
    const r=decompile(read(stem+'.luauc'),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(named)expect(r.source).toMatch(/local (\w+) = \{ selected = \w+\.entry \}\nreturn \1\b/);
    else expect(r.source).toMatch(/return \{ selected = \w+\.entry \}/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),'luvex-return-single-'));
    try{
      const run=(body:string)=>{
        const path=join(dir,'witness.luau');
        writeFileSync(path,`local function load(...)
${body}
end
local seen, answer, sentinel = 0, {}, {}
local probe = setmetatable({}, { __index = function(_, key)
  seen += 1
  assert(key == "entry")
  if seen == 3 then error(sentinel) end
  return if seen == 1 then answer else nil
end })
local first = load(probe)
local second = load(probe)
local ok, err = pcall(load, probe)
print(first ~= second, first.selected == answer, next(second) == nil, ok, err == sentinel, seen)`);
        return execFileSync(vm,['-O2',path],{encoding:'utf8',timeout:5000});
      };
      const original=run(read(named?'single-field-named.luau':'single-field.luau').toString());
      expect(original.trim()).toBe('true\ttrue\ttrue\tfalse\ttrue\t3');
      expect(run(r.source)).toBe(original);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

it.each(['late-writes-O0g2','late-writes-O2g2','late-writes-exposed-O0g2','late-writes-exposed-O2g2'])(
  'retains initial export allocation and observable publication for %s',stem=>{
    const exposed=stem.includes('-exposed-');
    const r=decompile(read(stem+'.luauc'),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(!exposed)expect(r.source).toMatch(/^local Package = \{\}/);
    else expect(r.source).toMatch(/\("before", Package\)/);
    const publication=['Package.copy = copy','Package.snapshot = snapshot','Package.replace = replace'];
    expect(publication.every((assignment,i)=>i===0?r.source.includes(assignment):
      r.source.indexOf(assignment)>r.source.indexOf(publication[i-1]!))).toBe(true);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),'luvex-late-export-'));
    try{
      const run=(body:string)=>{
        const path=join(dir,'witness.luau');
        writeFileSync(path,`local function load(...)
${body}
end
local seen, sentinel = {}, {}
local prior
local function probe(event, record)
  seen[#seen+1] = event
  if record then
    assert(record.copy == nil)
    record.extra = sentinel
    prior = record
  end
end
local value, updated = {}, {}
local a = load(probe, value)
local b = load(function() end, value)
local result = table.pack(a.replace(updated))
local packed = table.pack(a.copy("v", nil, 8, nil))
print(a == prior, a.extra == sentinel, a ~= b, a.snapshot() == updated, b.snapshot() == value,
      result[1] == value, result[3] == updated, result.n, result[2], result[4])
print(packed.n, packed[1], packed[2], packed[3], packed[4], table.concat(seen, ","))
`);
        return execFileSync(vm,['-O2',path],{encoding:'utf8',timeout:5000});
      };
      const original=run(read(exposed?'late-writes-exposed.luau':'late-writes.luau').toString());
      expect(original.trim().split('\n')).toEqual([
        [exposed,exposed,true,true,true,true,true,4,'nil','nil'].join('\t'),
        '4\tv\tnil\t8\tnil\tbefore,snapshot',
      ]);
      expect(run(r.source)).toBe(original);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
