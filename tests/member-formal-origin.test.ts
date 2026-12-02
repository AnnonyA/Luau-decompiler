import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(name:string)=>readFileSync(new URL(`./fixtures/member-formal-origin/${name}`,import.meta.url));

it('pins native member parameter fixtures',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g2','O1g2','O2g2'])('keeps a dot export distinct from a true receiver at %s',profile=>{
  const r=decompile(read(profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('function module.update(payload)');
  expect(r.source).toContain('function module:query()');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-member-formal-'));
  try {
    const run=(text:string)=>{
      const file=join(dir,'probe.luau');
      writeFileSync(file,`local function setup()
${text}
end
local module = setup()
local touches = 0
local item = setmetatable({}, { __index = function(_, key)
    touches += 1
    print(touches, key)
    return touches + 10
end })
local a = table.pack(module.update(item))
local b = table.pack(module:query())
print(a.n, a[1], a[2], a[3], b.n, b[1], b[2], b[3])`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const original=run(read('original.luau').toString());
    expect(original).toBe('1\tValue\n2\tValue\n3\t15\tnil\t12\t3\t9\tnil\t15\n');
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
