import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.js';
import {restoreLinkedClosureNames} from '../src/reconstruct/LinkedClosureNames.js';
import {block,chunk,ident} from '../src/ast/Ast.js';
import type {FunctionDeclaration} from '../src/ast/Ast.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/linked-closure-shadow/'+f,import.meta.url));
const bytes=read('linked-closure-shadow-O1g2+x3.luauc');
const opts={opcodeEncoding:'official'} as const;

it('restores the linked local name without shadowing a global outside its block',()=>{
  const r=decompile(bytes,opts);
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/local function measure\(/);
  expect(r.source).toContain('print(measure(5))');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-linked-closure-'));
  try{
    const run=(code:string)=>{
      const path=join(dir,'witness.luau');
      writeFileSync(path,`function measure(n) return n * 10 end\nlocal function probe(...)\n${code}\nend\nprobe(true)\nprobe(false)\n`);
      return execFileSync(vm,[path],{encoding:'utf8',timeout:5000});
    };
    const expected=run(read('linked-closure-shadow.luau').toString());
    expect(expected).toBe('3\t3\tnil\t2\n50\n50\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('rejects an exact prototype name if that would capture a live global',()=>{
  const module=normalizeControlFlow(decodeOnly(bytes,opts).module);
  const owner=module.prototypes[module.mainProtoId]!;
  const ins=owner.instructions.find(i=>i.mnemonic==='NEWCLOSURE'||i.mnemonic==='DUPCLOSURE')!;
  const f:FunctionDeclaration={kind:'function-decl',local:true,name:'measure2',params:[],isVararg:false,
    body:block([{kind:'return',values:[ident('measure')]}]),creationSite:{ownerProtoId:owner.id,pc:ins.pc}};
  const ast=chunk([f,{kind:'return',values:[ident('measure2')]}]);
  restoreLinkedClosureNames(ast,module);
  expect(f.name).toBe('measure2');
});

it('does not treat a fabricated x5 prototype spelling as a linked source name',()=>{
  const transformed=read('linked-closure-shadow-O2g2+x5.luauc');
  const r=decompile(transformed,opts);
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.module.prototypes.some(p=>p.locals.length>0)).toBe(true);
  expect(r.source).not.toMatch(/local function measure\(/);
});

it.each(['field-ref','field-runtime-record'])('does not promote a field-named closure to a source-local name (%s)',stem=>{
  const input=read(stem+'.luauc');
  const r=decompile(input,opts);
  if(!r.ok)throw Error(r.error);
  expect(r.module.prototypes.some(p=>p.debugName==='measure')).toBe(true);
  expect(r.module.prototypes.every(p=>p.locals.length===0)).toBe(true);
  expect(r.source).toMatch(/local function measure2\(/);
  expect(r.source).not.toMatch(/local function measure\(/);
  expect(r.validation).toEqual([]);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-export-linked-closure-'));
  try{
    const run=(body:string)=>{
      const file=join(dir,'witness.luau');
      writeFileSync(file,`function measure(n) return n * 10 end
function receiver() return {} end
local probe=function(...)\n${body}\nend
probe(true)
probe(false)
`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(read(stem+'.luau').toString());
    expect(expected).toBe('3\t4\tnil\t2\n50\n50\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
