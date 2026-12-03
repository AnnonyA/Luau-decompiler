import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/call-argument-scratch/'+f,import.meta.url));

it('pins the two profiles of the first-argument contrast',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each([0,2])('preserves native predicate and callee lookup order at O%d',opt=>{
  const r=decompile(read(`O${opt}g2.luauc`),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(opt===0) {
    expect(r.source).toContain('(assert)(type(first) == "number", "bad first argument")');
    expect(r.source).toContain('(assert)(type(second) == "string", "bad second argument")');
    expect(r.source).not.toContain('local result');
  } else {
    expect(r.source).toContain('assert(type(first) == "number", "bad first argument")');
    expect(r.source).toContain('assert(type(second) == "string", "bad second argument")');
    expect(r.source).not.toContain('local result');
  }

  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const folder=mkdtempSync(join(tmpdir(),'luvex-local-callee-'));
  try {
    const run=(body:string)=>{
      const file=join(folder,'witness.luau');
      writeFileSync(file,`local function load()
${body}
end
local check = load()
local env = setmetatable({}, {
    __index = function(_, key)
        print("lookup", key)
        if key == "type" then return function(value)
            print("type", value)
            return type(value)
        end end
        if key == "assert" then return function(value, message)
            print("check", value, message)
        end end
        error(key)
    end
})
setfenv(check, env)
check(false, "visible second argument")`);
      return execFileSync(vm,[`-O${opt}`,file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(read('original.luau').toString());
    if(opt===0) expect(expected).toMatch(/^lookup\tassert\nlookup\ttype\n/);
    else expect(expected).toMatch(/^lookup\ttype\ntype\tfalse\nlookup\tassert\n/);
    expect(expected).toContain('check\tfalse\tbad first argument');
    expect(expected).toContain('check\ttrue\tbad second argument');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(folder,{recursive:true,force:true});}
});
