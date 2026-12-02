import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';
const files=(name:string)=>readFileSync(new URL(`./fixtures/detached-local-spelling/${name}`,import.meta.url));
it('pins true transformation-level fixtures, without using original source in the engine',()=>{
  for(const line of files('sha256.txt').toString().trim().split('\n')){
    const [hash,name]=line.split('  ');
    expect(createHash('sha256').update(files(name!)).digest('hex')).toBe(hash);
  }
});
it.each([
  ['orphan-role-x3.luauc','original.luau','players_list','PlayersList'],
  ['roster_cards-x5.luauc','roster_cards.luau','roster_cards','RosterCards'],
  ['orphan-role-x5.luauc','original.luau','players_list','PlayersList'],
])('preserves field behavior without assigning detached spellings in %s',(input,original,name,key)=>{
  const result=decompile(files(input),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.module.strings).toContain(name);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-local-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nlocal rows={7,9}\nprint(f({${key}=rows}) == rows)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files(original).toString());
    expect(expected).toBe('7\t2\ntrue\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['native','x3','x5'])('keeps numeric-loop behavior at %s without guessing from detached spellings',(profile)=>{
  const r=decompile(files(`one-induction-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile==='native')expect(r.module.prototypes.some(p=>p.locals.some(l=>l.name==='i'))).toBe(true);
  else expect(r.source).toMatch(/for index =/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-induction-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf(4)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('one-induction.luau').toString());
    expect(expected).toBe('30\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('keeps iterator output roles without guessing disconnected names at %s',(profile)=>{
  const result=decompile(files(`paired-iterator-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).not.toMatch(/for k, v in pairs\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-iterator-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf({hello=7, hi=9})\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('paired-iterator.luau').toString());
    expect(expected).toBe('23\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('keeps the additive binding behavior without guessing its source name at %s',(profile)=>{
  const result=decompile(files(`additive-accumulator-${profile}.luauc`),{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).not.toMatch(/local acc(?:: number)? = 0/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-accumulator-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,`local f=function(...)\n${body}\nend\nf(6)\n`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('additive-accumulator.luau').toString());
    expect(expected).toBe('42\n');
    expect(run(result.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('keeps qualified alias behavior and return arity at %s',profile=>{
  const r=decompile(files('qualified-alias-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toContain('= table.insert');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-qualified-'));
  try{
    const run=(body:string)=>{
      const file=join(dir,'test.luau');
      writeFileSync(file,`local f=function(...)\n${body}\nend\nlocal r=table.pack(f())\nprint(r.n,r[1],r[2],r[3])`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('qualified-alias.luau').toString());
    expect(expected).toBe('3\tinitial\tnil\tnext\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('does not lend an orphan scalar name to an unrelated loop at %s',profile=>{
  const r=decompile(files('induction-cross-owner-'+profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/for index\s*=/);
  if(profile==='O1g2+x3'){
    expect(r.module.strings).toEqual(expect.arrayContaining(['i','step']));
    expect(r.module.prototypes.every(p=>p.locals.length===0)).toBe(true);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-detached-cross-owner-'));
  try{
    const run=(body:string)=>{
      const file=join(dir,'test.luau');
      writeFileSync(file,`local function f(...)\n${body}\nend
local scalar=f(3)
print("scalar", scalar(-4))`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(files('induction-cross-owner.luau').toString());
    expect(expected).toBe('18\n4\nscalar\t4\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(['O1g2+x3','O2g2+x5'])('rejects a detached scalar label from the same prototype at %s',profile=>{
  const input=files('induction-same-proto-'+profile+'.luauc');
  const r=decompile(input,{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.module.prototypes).toHaveLength(1);
  expect(r.module.strings).toEqual(expect.arrayContaining(['i','step']));
  expect(r.source).toMatch(/for index\s*=/);
});


it.each(['O1g2+x3','O2g2+x5'])('does not steal an unrelated scalar spelling at %s',profile=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-orphan-role-'));
  try{
    for(const [stem,spelling,args,expected] of [
      ['iterator-unrelated-short','k','{hello=7, hi=9}, -4','4\n23\t4\n'],
      ['accumulator-unrelated-short','acc','6, -4','4\n42\t4\n'],
    ] as const){
      const rebuilt=decompile(files(stem+'-'+profile+'.luauc'),{opcodeEncoding:'official'});
      if(!rebuilt.ok)throw Error(rebuilt.error);
      expect(rebuilt.module.strings).toContain(spelling);
      expect(rebuilt.validation).toEqual([]);
      if(spelling==='k')expect(rebuilt.source).not.toMatch(/for k,/);
      else expect(rebuilt.source).not.toMatch(/local acc(?:: number)? = 0/);
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const run=(body:string)=>{
        const script=join(dir,'witness.luau');
        writeFileSync(script,`local f=function(...)\n${body}\nend\nf(${args})\n`);
        return execFileSync(vm,[script],{encoding:'utf8',timeout:5000});
      };
      expect(run(files(stem+'.luau').toString())).toBe(expected);
      expect(run(rebuilt.source)).toBe(expected);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});


it.each(['O1g2+x3','O2g2+x5'])('does not apply a different original local name to an unrelated matching role at %s',profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const dir=mkdtempSync(join(tmpdir(),'luvex-role-provenance-'));
  try {
    for(const [stem,spelling,forbidden,args,trace] of [
      ['same-module-property','label_text',/local label_text = [a-zA-Z0-9_]+\.LabelText/,'{LabelText="the label"},-4','4\nthe label\t4\n'],
      ['library-alias','table_insert',/local table_insert = table\.insert/,'-4','4\nentry\t4\n'],
    ] as const) {
      const r=decompile(files(stem+'-'+profile+'.luauc'),{opcodeEncoding:'official'});
      if(!r.ok)throw Error(r.error);
      expect(r.module.strings).toContain(spelling);
      expect(r.validation).toEqual([]);
      expect(r.source).not.toMatch(forbidden);
      if(!vm)continue;
      const run=(body:string)=>{
        const file=join(dir,'witness.luau');
        writeFileSync(file,`local f=function(...)\n${body}\nend\nf(${args})\n`);
        return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
      };
      expect(run(files(stem+'.luau').toString())).toBe(trace);
      expect(run(r.source)).toBe(trace);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
