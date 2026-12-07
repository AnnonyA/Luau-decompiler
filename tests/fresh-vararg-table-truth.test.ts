import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {decompile} from '../src/decompile.ts';
import {abc,ad,compile,decode,Opcode,proto} from './helpers.ts';

const packet=(fresh:boolean, alternate?: "table" | "argument", padding=0)=>proto({numParams:3,isVararg:true,instructions:[
 abc(Opcode.PREPVARARGS,3), abc(Opcode.NEWTABLE,3,1),0,
 ...(alternate ? [
  ad(Opcode.JUMPIF,2,2), abc(Opcode.MOVE,4,3), ad(Opcode.JUMP,0,1),
  abc(Opcode.MOVE,4,alternate==="table"?3:2),
 ] : [abc(Opcode.MOVE,4,fresh?3:2)]),
 ...Array.from({length:padding},()=>abc(Opcode.NOP,0)),
 ad(Opcode.JUMPIFNOT,4,2), // 4 -> 7
 abc(Opcode.MOVE,5,0), ad(Opcode.JUMP,0,1), abc(Opcode.MOVE,5,1),
 ad(Opcode.LOADN,6,42), abc(Opcode.SETTABLE,6,3,5),
 abc(Opcode.GETVARARGS,6,0), abc(Opcode.SETLIST,3,6,0),1, abc(Opcode.RETURN,3,2),
]});

it.each([true,false])('threads only the truth test of a known allocation (%s)',fresh=>{
 const module=decode(packet(fresh)).module;
 const body=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
 expect(body.instructions.some(i=>i.opcode===Opcode.JUMPIFNOT)).toBe(!fresh);
 expect(body.instructions.filter(i=>i.opcode===Opcode.NEWTABLE)).toHaveLength(1);
 expect(body.instructions.filter(i=>i.opcode===Opcode.SETLIST)).toHaveLength(1);
});

it.each([["table",0,false], ["argument",0,true], [undefined,450,false]] as const)(
 'keeps the table proof across both predecessors or its bounded fallback (%s, %s)', (alternate,padding,retained)=>{
  const module=decode(packet(true,alternate,padding)).module;
  const body=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
  expect(body.instructions.some(i=>i.opcode===Opcode.JUMPIFNOT)).toBe(retained);
  expect(body.instructions.filter(i=>i.opcode===Opcode.NEWTABLE)).toHaveLength(1);
  expect(body.instructions.filter(i=>i.opcode===Opcode.SETLIST)).toHaveLength(1);
 },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('retains the same record and every vararg, including holes and an overwritten numeric key',()=>{
 const funcs=[true,false].map(fresh=>{
  const child=packet(fresh);
  const output=decompile(compile(proto({children:[child],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]})),
   {opcodeEncoding:'official'});
  if(!output.ok)throw Error(output.error);
  return '(function()\n'+output.source+'\nend)()';
 });
 const dir=mkdtempSync(join(tmpdir(),'luvex-fresh-vararg-truth-'));
 try{
  const file=join(dir,'run.luau');
  writeFileSync(file,`local known,unknown=${funcs.join(',')}
for _,fn in {known,unknown} do
 for _,key in {"n",1} do
  local t=fn(key,"alt",false,10,nil,30,nil)
  print(t.n,t.alt,table.unpack(t,1,4))
 end
end
`);
  expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:'utf8'}).trimEnd().split('\n')).toEqual([
   '42\tnil\t10\tnil\t30\tnil','nil\tnil\t10\tnil\t30\tnil',
   'nil\t42\t10\tnil\t30\tnil','nil\t42\t10\tnil\t30\tnil',
  ]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
