import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.js';
import {restoreDebugShadowNames} from '../src/reconstruct/DebugShadowNames.js';
import {chunk,type LocalDeclaration} from '../src/ast/Ast.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/fixed-tuple-native-names/'+f,import.meta.url));
const opts={opcodeEncoding:'official'} as const;

it('pins both debug and stripped native result packs',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g1','O0g2','O1g2','O2g2'])('restores fixed tuple names and keeps both nil positions at %s',tag=>{
  const r=decompile(read(tag+'.luauc'),opts);
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(tag.endsWith('g2')) {
    expect(r.source).toContain('local success, hole, payload, tail = get("inner")');
    expect(r.source).toContain('return success, hole, payload, tail');
  }else expect(r.source).not.toContain('local success, hole, payload, tail');
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-fixed-tuple-names-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'witness.luau');
      writeFileSync(p,`local function load()
${body}
end
local f=load()
local function get(scope)
    print(scope)
    return scope == "outer", nil, scope, nil, 456
end
local function emit(...)
    local r=table.pack(...); print(r.n,r[1],r[2],r[3],r[4])
end
emit(f(get,emit))`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const original=run(read('original.luau').toString());
    expect(original).toBe('outer\ninner\n4\tfalse\tnil\tinner\tnil\n4\ttrue\tnil\touter\tnil\n');
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('refuses an AST list whose arity does not match the linked native call',()=>{
  const bytes=read('O0g2.luauc');
  const raw=decodeOnly(bytes,opts).module;
  const normalized=normalizeControlFlow(raw);
  const r=decompile(bytes,opts);
  if(!r.ok)throw Error(r.error);
  const fn=r.ast.body.statements.find(s=>s.kind==='function-decl');
  if(fn?.kind!=='function-decl')throw Error('fixture function');
  const decl=fn.body.statements.find(s=>s.kind==='local'&&s.names.length===4);
  if(decl?.kind!=='local')throw Error('fixture tuple');
  const edited:LocalDeclaration={...decl,names:['scratch1','scratch2','scratch3']};
  restoreDebugShadowNames(chunk([edited]),normalized,raw);
  expect(edited.names).toEqual(['scratch1','scratch2','scratch3']);
});
