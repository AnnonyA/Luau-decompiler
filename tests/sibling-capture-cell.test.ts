import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';
import {analyzeBindings} from '../src/analysis/Bindings.js';
import {decodeBytecode} from '../src/decode/Decoder.js';
import {CaptureType} from '../src/decode/Opcode.js';

const read = (file:string) => readFileSync(new URL('./fixtures/sibling-capture-cell/'+file, import.meta.url));
it.each(['O0g2+s4','O0g1','O1g1','O2g1'])('keeps the getter independent only for VAL/REF: %s', profile=>{
  const file=profile+'.luauc', bytes=read(file);
  const digest=read('sha256.txt').toString().split('\n').find(s=>s.endsWith('  '+file))?.split(' ')[0];
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const val=profile.includes('+s4'), {module}=decodeBytecode(bytes,{opcodeEncoding:'official'});
  const captures=module.prototypes[module.mainProtoId]!.instructions.flatMap(i=>i.capture?[i.capture]:[]);
  expect(captures).toEqual([{type:val?CaptureType.VAL:CaptureType.REF,source:0},{type:CaptureType.REF,source:0}]);
  const result=decompile(bytes,{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  const fns=result.ast.body.statements.filter(s=>s.kind==='function-decl');
  const readStmt=fns.find(s=>s.params.length===0)?.body.statements.find(s=>s.kind==='return');
  const writeStmt=fns.find(s=>s.params.length===1)?.body.statements.find(s=>s.kind==='assign');
  const readExp=readStmt?.values[0], writeExp=writeStmt?.targets[0];
  const bindings=analyzeBindings(result.ast.body).bindings;
  const getter=bindings.find(b=>b.reads.some(r=>r.node===readExp));
  const setter=bindings.find(b=>b.writes.some(r=>r.node===writeExp));
  expect(getter).toBeDefined(); expect(setter).toBeDefined();
  expect(getter===setter).toBe(!val);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-capture-cell-'));
  try{
    const path=join(dir,'runtime.luau');
    writeFileSync(path,'local function chunk(...)\n'+result.source+'\nend\nprint(chunk())\n');
    const output=execFileSync(vm,[path],{encoding:'utf8'}).trim().split('\n');
    expect(output).toEqual(val?['true\ttrue\ttrue\ttrue','false\ttrue']:['true\tfalse\ttrue\ttrue','true\ttrue']);
  }finally{rmSync(dir,{force:true,recursive:true});}
});
