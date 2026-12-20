import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {abc,Opcode,proto,sourceOf,ad} from './helpers.ts';

function deferred(capacity:number,hash=0){
  return sourceOf(proto({instructions:[abc(Opcode.NEWTABLE,0,hash),capacity,abc(Opcode.RETURN,0,2)]}));
}

it('preserves a small native reserve without reading any globals',()=>{
  expect(deferred(8)).toContain('{ nil, nil, nil, nil, nil, nil, nil, nil }');
  expect(deferred(0)).toContain('{}');
  // Mixed reservations must use the exact, bounded layout, not silently
  // become plain arrays; hash-only and oversized shapes stay off that path.
  const mixed = deferred(8, 2);
  expect(mixed).toContain('{ [-1] = nil, [-2] = nil, ... }');
  expect(mixed).not.toContain('table.create');
  expect(deferred(0, 2)).not.toContain('[-1] = nil');
  expect(deferred(8, 6)).not.toContain('[-1] = nil');
  expect(deferred(65536, 2)).not.toContain('[-1] = nil');
  expect(deferred(65536)).not.toContain('nil, nil');
  const filled=sourceOf(proto({instructions:[abc(Opcode.NEWTABLE,0),2,
    ad(Opcode.LOADN,1,17),ad(Opcode.LOADN,2,23),abc(Opcode.SETLIST,0,1,3),1,abc(Opcode.RETURN,0,2)]}));
  expect(filled).toMatch(/\{\s*17,\s*23\s*\}/);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('retains the same border and append index after separate sparse writes',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-array-capacity-'));
  try{
    const script=join(dir,'capacity.luau');
    for(const size of [8,16]){
      const make=deferred(size);
      writeFileSync(script,`local tableResult=(function()\n${make}\nend)()\nlocal t=tableResult\nlocal alias=t\nprint(next(t)==nil, #t)\nt[1],t[2],t[3],t[${size}] = false,2,3,${size}\ntable.insert(t,"end")\nprint(alias==t,#t,t[1],t[4],t[${size+1}])\n`);
      for(const opt of ['-O0','-O1','-O2']){
        const output=execFileSync(process.env.LUVEX_NATIVE_LUAU!,[opt,script],{encoding:'utf8',timeout:6000});
        expect(output).toBe('true\t0\ntrue\t3\tfalse\tnil\tend\n');
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('pads a fixed list prefix without padding an open list tail', () => {
  const fixed = sourceOf(proto({ instructions: [
    abc(Opcode.NEWTABLE, 0), 8,
    ad(Opcode.LOADN, 1, 11), abc(Opcode.LOADNIL, 2), ad(Opcode.LOADN, 3, 17),
    abc(Opcode.SETLIST, 0, 1, 4), 1,
    abc(Opcode.RETURN, 0, 2),
  ] }));
  expect(fixed).toContain('{ 11, nil, 17, nil, nil, nil, nil, nil }');

  const open = sourceOf(proto({ isVararg: true, instructions: [
    abc(Opcode.PREPVARARGS, 0),
    abc(Opcode.NEWTABLE, 0), 8,
    abc(Opcode.GETVARARGS, 1, 0),
    abc(Opcode.SETLIST, 0, 1, 0), 1,
    abc(Opcode.RETURN, 0, 2),
  ] }));
  expect(open).toContain('{ ... }');
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps the native border after an underfilled fixed list', () => {
  const result = sourceOf(proto({ instructions: [
    abc(Opcode.NEWTABLE, 0), 16,
    abc(Opcode.LOADB, 1, 0), ad(Opcode.LOADN, 2, 29),
    abc(Opcode.LOADNIL, 3), ad(Opcode.LOADN, 4, 41),
    abc(Opcode.SETLIST, 0, 1, 5), 1,
    abc(Opcode.RETURN, 0, 2),
  ] }));
  const exercise = `local alias = t
print(#t, t[1], t[4], next(t))
table.insert(t, "added")
print(alias == t, #t, t[3], t[5])`;
  const dir = mkdtempSync(join(tmpdir(), 'luvex-underfilled-list-'));
  try {
    const oracle = join(dir, 'oracle.luau');
    const rebuilt = join(dir, 'rebuilt.luau');
    writeFileSync(oracle, `local t = { false, 29, nil, 41, ${Array(12).fill('nil').join(', ')} }\n${exercise}`);
    writeFileSync(rebuilt, `local t = (function()\n${result}\nend)()\n${exercise}`);
    for (const opt of ['-O0', '-O1', '-O2']) {
      const expected = execFileSync(process.env.LUVEX_NATIVE_LUAU!, [opt, oracle], { encoding: 'utf8', timeout: 6000 });
      expect(expected).toBe('2\tfalse\t41\t1\tfalse\ntrue\t4\tadded\tnil\n');
      expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [opt, rebuilt], { encoding: 'utf8', timeout: 6000 })).toBe(expected);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('retains an in-array indexed store after a fixed SETLIST without preallocating a hash', () => {
  const source = sourceOf(proto({ instructions: [
    abc(Opcode.NEWTABLE, 0), 8,
    ad(Opcode.LOADN, 1, 13), ad(Opcode.LOADN, 2, 19),
    abc(Opcode.SETLIST, 0, 1, 3), 1,
    ad(Opcode.LOADN, 1, 71), abc(Opcode.SETTABLEN, 1, 0, 4),
    abc(Opcode.RETURN, 0, 2),
  ] }));
  expect(source).toContain('{ 13, 19, nil, nil, 71, nil, nil, nil }');
});

it('does not synthesize a mixed allocation when a preceding key may rehash before SETLIST', () => {
  const source = sourceOf(proto({ constants: [{ kind: 'string', value: 'flag' }], instructions: [
    abc(Opcode.NEWTABLE, 0, 2), 8,
    abc(Opcode.LOADB, 1, 1), abc(Opcode.SETTABLEKS, 1, 0), 0,
    ad(Opcode.LOADN, 1, 11), abc(Opcode.SETLIST, 0, 1, 2), 1,
    abc(Opcode.RETURN, 0, 2),
  ] }));
  expect(source).not.toContain('[-1] = nil');
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves both capacities and leaves no seed keys in a mixed table', () => {
  const result = sourceOf(proto({ instructions: [
    abc(Opcode.NEWTABLE, 0, 5), 16,
    abc(Opcode.LOADB, 1, 0), abc(Opcode.SETTABLEN, 1, 0, 0),
    ad(Opcode.LOADN, 1, 29), abc(Opcode.SETTABLEN, 1, 0, 1),
    ad(Opcode.LOADN, 1, 41), abc(Opcode.SETTABLEN, 1, 0, 3),
    abc(Opcode.RETURN, 0, 2),
  ] }));
  expect(result).not.toContain('table.clear');
  const exercise = `local alias = t
local ok, _ = pcall(next, t, -1)
print(ok, #t, t[4])
t.alpha = 1
t.delta = 7
t.bravo = 12
t[-1] = 13
t[0] = 5
t[19] = 99
local out = {}
for k, v in pairs(t) do
  out[#out + 1] = tostring(k) .. "=" .. tostring(v)
end
print(alias == t, #t, table.concat(out, ","))`;
  const dir = mkdtempSync(join(tmpdir(), 'luvex-mixed-capacity-'));
  try {
    const oracle = join(dir, 'oracle.luau');
    const rebuilt = join(dir, 'rebuilt.luau');
    // An independently spelled native table with nine record slots rounds
    // to sixteen; native clear preserves both reservations.
    const seed = Array.from({length: 9}, (_, i) => `reserve${i} = false`).join(', ');
    writeFileSync(oracle, `local t = { ${seed}, ${Array(16).fill('nil').join(', ')} }\ntable.clear(t)\nt[1], t[2], t[4] = false, 29, 41\n${exercise}`);
    writeFileSync(rebuilt, `local t = (function()\n${result}\nend)()\n${exercise}`);
    for (const opt of ['-O0', '-O1', '-O2']) {
      const expected = execFileSync(process.env.LUVEX_NATIVE_LUAU!, [opt, oracle], { encoding: 'utf8', timeout: 6000 });
      expect(expected).toMatch(/^false\t2\t41\ntrue\t2\t/);
      expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [opt, rebuilt], { encoding: 'utf8', timeout: 6000 })).toBe(expected);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
