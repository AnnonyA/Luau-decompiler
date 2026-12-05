import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {block,ident,lit,type Statement} from '../src/ast/Ast.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';
import {recoverNativeLinkedSearch} from '../src/reconstruct/NativeLinkedSearchRecovery.ts';

const fixture=(s:string)=>readFileSync(new URL(`./fixtures/native-private-chain-search/${s}`,import.meta.url));
it('pins linked-search and metatable controls',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [sum,f]=line.split('  ');
    expect(createHash('sha256').update(fixture(f!)).digest('hex')).toBe(sum);
  }
});
it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'restores finite private searches but preserves proxied lookup frames in %s',profile=>{
    for(const sample of ['static','observed']){
      const bytes=fixture(`${sample}-${profile}.luauc`),r=decompile(bytes,{opcodeEncoding:'official'});
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      if(profile.startsWith('O2')){
        const copies=r.source.match(/= includes\(/g)?.length??0;
        const wrapped=r.source.match(/= report\(/g)?.length??0;
        if(sample==='static'){
          expect(wrapped).toBe(2);
          expect(copies).toBe(0);
          const b=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
          if(!b.ok)throw Error(b.error);
          expect(b.source).not.toContain('= includes(');
          expect(b.source).not.toContain('= report(');
        }else{
          expect(copies).toBe(0);
          expect(wrapped).toBe(0);
        }
      }
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const d=mkdtempSync(join(tmpdir(),'luvex-private-chain-'));
      try{
        const fn=join(d,'harness.luau'),opt='-'+profile.slice(0,2);
        function run(source:string,flag=opt){
          writeFileSync(fn,source);
          return execFileSync(vm!,[flag,fn],{encoding:'utf8',timeout:5000});
        }
        const original=run(fixture(sample+'.luau').toString());
        expect(run(r.source)).toBe(original);
        if(sample==='static')expect(run(r.source,'-O0')).toBe(original);
      }finally{rmSync(d,{recursive:true,force:true});}
    }
  },
);


it('requires the observed formatted result, not only the same chain walk',()=>{
  const r=decompile(fixture('static-O2g2.luauc'),{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!r.ok)throw Error(r.error);
  let changed=false;
  for(const s of r.ast.body.statements){
    if(s.kind!=='if')continue;
    const tail=s.consequent.statements.at(-1);
    if(tail?.kind!=='assign'||tail.values[0]?.kind!=='if-expr')continue;
    const v=tail.values[0].consequent;
    if(v.kind!=='literal'||v.value!=='hit:trunk')continue;
    tail.values[0].consequent={kind:'literal',value:'different result'};
    changed=true;
  }
  expect(changed).toBe(true);
  const output=printLuau(recoverNativeLinkedSearch(r.ast,r.module));
  expect(output).not.toContain('= report(root, "trunk")');
  expect(output).toContain('includes(root, "trunk")');
});


it('reuses the single store to an uncaptured tail-result cell',()=>{
  const bytes=fixture('static-O2g2.luauc');
  function normalized(captured:boolean){
    const b=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
    if(!b.ok)throw Error(b.error);
    const target=b.ast.body.statements.find(s=>s.kind==='if'&&s.consequent.statements[2]?.kind==='while');
    if(target?.kind!=='if')throw Error('missing native search');
    const [,flag,loop,result]=target.consequent.statements;
    if(flag?.kind!=='local'||loop?.kind!=='while'||loop.body.statements[0]?.kind!=='if'||
      result?.kind!=='assign'||result.values[0]?.kind!=='if-expr')throw Error('missing copied result');
    const expr=(name:string,value:boolean):Statement=>({kind:'assign',targets:[ident(name)],values:[lit(value)]});
    flag.names=['runTailProof'];flag.values=[lit(true)];
    loop.body.statements[0].consequent.statements=[expr('scratchProof',true),expr('runTailProof',false),{kind:'break'}];
    result.values[0].test=ident('scratchProof');
    target.consequent.statements.splice(3,0,{kind:'if',test:ident('runTailProof'),
      consequent:block([expr('scratchProof',false)]),branches:[]});
    b.ast.body.statements.unshift({kind:'local',names:['scratchProof'],values:[lit(null)]});
    if(captured)b.ast.body.statements.splice(1,0,{kind:'function-decl',local:true,name:'observeScratch',params:[],isVararg:false,
      body:block([{kind:'return',values:[ident('scratchProof')]}])});
    return printLuau(recoverNativeLinkedSearch(b.ast,b.module));
  }
  expect(normalized(false)).toContain('scratchProof = includes(root, "trunk")');
  expect(normalized(true)).not.toContain('scratchProof = includes(');
});

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'keeps a folded nil-search tail as one result and does not guess a numeric key in %s',profile=>{
    for(const sample of ['nil-string','nil-number']){
      const r=decompile(fixture(`${sample}-${profile}.luauc`),{opcodeEncoding:'official'});
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      if(profile==='O2g2')expect(r.source).not.toContain('report(nil,');
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const dir=mkdtempSync(join(tmpdir(),'luvex-nil-search-'));
      try{
        const f=join(dir,'root.luau');
        writeFileSync(f,r.source);
        const last=sample==='nil-string'?'blank':'7';
        expect(execFileSync(vm,['-O0',f],{encoding:'utf8',timeout:5000})).toBe(`hit:trunk\tmiss:absent\tmiss:${last}\n`);
      }finally{rmSync(dir,{recursive:true,force:true});}
    }
  },
);

it('restores the stock Rosetta nil-search proof only for the string specialization',()=>{
  // Rosetta 6's stock compiler keeps false LOADB for the erased test; the
  // native CLI compiler lacks this evidence and must leave its literal alone.
  for(const sample of ['nil-string','nil-number']){
    const bytes=fixture(`${sample}-rosetta-O2g2.luauc`);
    const r=decompile(bytes,{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(sample==='nil-string')expect(r.source).toContain('(report(nil, "blank"))');
    else expect(r.source).not.toContain('report(nil,');
    const base=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
    if(!base.ok)throw Error(base.error);
    expect(base.source).not.toContain('(report(nil,');
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-folded-nil-search-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${sample}.luau`));writeFileSync(rebuilt,r.source);
      const run=(file:string)=>execFileSync(vm,['-O0',file],{encoding:'utf8',timeout:5000});
      expect(run(rebuilt)).toBe(run(original));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
