import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';
import {analyzeBindings} from '../src/analysis/Bindings.js';
import {decodeBytecode} from '../src/decode/Decoder.js';
import {CaptureType,Opcode} from '../src/decode/Opcode.js';

const read=(name:string)=>readFileSync(new URL('./fixtures/parent-capture-update/'+name,import.meta.url));
it.each(['O0g2+s4','O0g1','O1g1','O2g1'])('drops only the link from a VAL getter to a rewritten parent cell: %s',profile=>{
  const val=profile.includes('+s4'),file=profile+'.luauc',bytes=read(file);
  const digest=read('sha256.txt').toString().split('\n').find(x=>x.endsWith('  '+file))?.split(' ')[0];
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const {module:m}=decodeBytecode(bytes,{opcodeEncoding:'official'}),ops=m.prototypes[m.mainProtoId]!.instructions;
  const caps=ops.filter(i=>i.capture);
  expect(caps.map(i=>i.capture)).toEqual([{type:val?CaptureType.VAL:CaptureType.REF,source:0},{type:CaptureType.REF,source:0}]);
  expect(ops.some(i=>i.pc>caps[0]!.pc && i.pc<caps[1]!.pc && [Opcode.IDIV,Opcode.IDIVK].includes(i.opcode) &&
    i.defs.includes(0) && i.uses.includes(0))).toBe(true);
  const result=decompile(bytes,{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  const block=result.ast.body, fns=block.statements.filter(s=>s.kind==='function-decl');
  const before=fns.find(f=>f.params.length===0)?.body.statements.find(s=>s.kind==='return')?.values[0];
  const writer=fns.find(f=>f.params.length===1)?.body.statements.find(s=>s.kind==='assign')?.targets[0];
  const bindings=analyzeBindings(block).bindings;
  const getterCell=bindings.find(b=>b.reads.some(r=>r.node===before));
  const setterCell=bindings.find(b=>b.writes.some(r=>r.node===writer));
  const update=block.statements.find(s=>s.kind==='assign'&&s.values[0]?.kind==='binary'&&s.values[0].op==='//');
  const parentCell=bindings.find(b=>b.writes.some(r=>r.statement===update));
  expect(getterCell).toBeDefined();expect(setterCell).toBeDefined();expect(parentCell).toBe(setterCell);
  expect(getterCell===parentCell).toBe(!val);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),'luvex-parent-val-'));
    try{
      const path=join(dir,'run.luau');writeFileSync(path,'local function chunk()\n'+result.source+'\nend\nprint(chunk())\n');
      expect(execFileSync(vm,[path],{encoding:'utf8'}).trim().split('\n')).toEqual(
        val?['-2.5\t-2.5\ttrue\t8\t8','-2.5\t8']:['0\t8\ttrue\t8\t8','8\t8']);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
