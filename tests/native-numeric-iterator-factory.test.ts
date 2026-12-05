import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';
import {reuseFreshClosureFactories} from '../src/reconstruct/NativeFreshClosureFactories.ts';

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-numeric-iterator-factory/${name}`,import.meta.url));
it('pins all worker-identity and ordering controls',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=line.split('  ');
    expect(createHash('sha256').update(fixture(file!)).digest('hex')).toBe(hash);
  }
});
it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'reuses only a pure fresh iterator factory with a proved slot argument in %s',profile=>{
    for(const sample of ['pure','observed']){
      const bytes=fixture(`${sample}-${profile}.luauc`);
      const result=decompile(bytes,{opcodeEncoding:'official'});
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      if(profile.startsWith('O2')){
        if(sample==='pure'){
          expect(result.source).toContain(' in range(3) do');
          expect(result.source).toContain(' in range(2) do');
          const base=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
          if(!base.ok)throw Error(base.error);
          expect(base.source).not.toContain(' in range(3) do');
        }else{
          expect(result.source.replace(/local function range\([^\n]*/, '')).not.toContain('range(');
        }
      }
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const dir=mkdtempSync(join(tmpdir(),'luvex-native-numeric-iterator-'));
      try {
        const file=join(dir,'script.luau'),opt="-"+profile.slice(0,2);
        function run(source:string,level=opt){
          writeFileSync(file,source);
          return execFileSync(vm!,[level,file],{encoding:'utf8',timeout:6000});
        }
        const expected=run(fixture(`${sample}.luau`).toString());
        expect(run(result.source)).toBe(expected);
        // Both iterator activations must still be fresh when the recovering
        // compiler does not optimize away the restored factory call.
        expect(run(result.source,'-O0')).toBe(expected);
      }finally{rmSync(dir,{recursive:true,force:true});}
    }
  },
);

it('recovers the iterator header only with the matching native allocation site',()=>{
  const bytes=fixture('table-order-O2g2.luauc');
  const result=decompile(bytes,{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local acc = \{\}\s+for [^\n]+ in sequence\(3\) do/);
  expect(result.source).not.toContain('local function_2');
  const raw=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!raw.ok)throw Error(raw.error);
  const acc=raw.ast.body.statements.find(s=>s.kind==='local'&&s.names[0]==='acc');
  if(acc?.kind!=='local'||acc.values[0]?.kind!=='table'||!acc.values[0].nativeTableSite)throw Error('missing native table site');
  acc.values[0].nativeTableSite.pc++;
  reuseFreshClosureFactories(raw.ast,normalizeControlFlow(raw.module));
  expect(printLuau(raw.ast)).not.toContain('in sequence(3) do');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-iterator-order-'));
  try{
    const p=join(dir,'script.luau');
    writeFileSync(p,result.source);
    expect(execFileSync(vm,['-O0',p],{encoding:'utf8',timeout:6000})).toBe('1\t4\t9\n');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('uses the same native argument packet inside a lexical block',()=>{
  const bytes=fixture('table-order-O2g2.luauc');
  const result=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!result.ok)throw Error(result.error);
  const {body}=result.ast;
  result.ast.body={kind:'block',statements:[{kind:'do',body}]};
  reuseFreshClosureFactories(result.ast,normalizeControlFlow(result.module));
  expect(printLuau(result.ast)).toMatch(/^do\n[\s\S]*local acc = \{\}\s+for [^\n]+ in sequence\(3\) do/);
});

it('refuses a same-prototype factory if the reconstructed return computes a different value',()=>{
  const bytes=fixture('table-order-O2g2.luauc');
  const result=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!result.ok)throw Error(result.error);
  const decl=result.ast.body.statements.find(s=>s.kind==='function-decl'&&s.name==='sequence');
  if(decl?.kind!=='function-decl')throw Error('missing factory');
  const ret=decl.body.statements[1];
  if(ret?.kind!=='return'||ret.values[0]?.kind!=='function-expr')throw Error('missing worker');
  const guard=ret.values[0].body.statements[1];
  if(guard?.kind!=='if'||guard.consequent.statements[0]?.kind!=='return')throw Error('missing result branch');
  guard.consequent.statements[0].values[1]={kind:'literal',value:123};
  reuseFreshClosureFactories(result.ast,normalizeControlFlow(result.module));
  expect(printLuau(result.ast)).not.toContain('in sequence(3) do');
});
