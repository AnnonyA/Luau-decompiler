import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {analyzeBindings} from '../src/analysis/Bindings.js';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.js';
import {restoreReturnedNativeRecordName} from '../src/reconstruct/ReturnedNativeRecordName.js';
import {ident} from '../src/ast/Ast.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/returned-native-record/'+f,import.meta.url));
const opts={opcodeEncoding:'official'} as const;

it('pins the native exported record and stripped contrast',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g1','O0g2','O2g2'])('uses only the local opening after its native table initializer at %s',tag=>{
 const bytes=read(tag+'.luauc'),r=decompile(bytes,opts);
 if(!r.ok)throw Error(r.error);
 const exit=r.ast.body.statements.at(-1);
 if(exit?.kind!=='return'||exit.values[0]?.kind!=='identifier')throw Error('fixture return');
 const binding=analyzeBindings(r.ast.body).bindings.find(b=>b.reads.some(x=>x.node===exit.values[0]));
 if(binding?.declaration.kind!=='local')throw Error('fixture bound record');
 binding.declaration.names[0]='module';
 for(const ref of binding.reads)ref.node.name='module';
 const raw=decodeOnly(bytes,opts).module;
 restoreReturnedNativeRecordName(r.ast,normalizeControlFlow(raw),raw);
 expect(binding.declaration.names[0]).toBe(tag.endsWith('g2')?'Kit':'module');
});

it('does not capture a global with the same native spelling',()=>{
 const bytes=read('O2g2.luauc'),r=decompile(bytes,opts);
 if(!r.ok)throw Error(r.error);
 const exit=r.ast.body.statements.at(-1);
 if(exit?.kind!=='return'||exit.values[0]?.kind!=='identifier')throw Error('fixture return');
 const binding=analyzeBindings(r.ast.body).bindings.find(b=>b.reads.some(x=>x.node===exit.values[0]));
 if(binding?.declaration.kind!=='local')throw Error('fixture bound record');
 binding.declaration.names[0]='module';
 for(const ref of binding.reads)ref.node.name='module';
 r.ast.body.statements.splice(-1,0,{kind:'expression-stmt',expression:{kind:'call',callee:ident('observe'),args:[ident('Kit')],open:false}});
 const raw=decodeOnly(bytes,opts).module;
 restoreReturnedNativeRecordName(r.ast,normalizeControlFlow(raw),raw);
 expect(binding.declaration.names[0]).toBe('module');
});
