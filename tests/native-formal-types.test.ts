import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {annotateNativeFormals,nativeFormalTypes} from '../src/reconstruct/NativeFormalTypes.ts';
import type {Prototype} from '../src/decode/Prototype.ts';

it('prints only distinguishable native formals and keeps method slots aligned',()=>{
  const fixture = readFileSync(new URL('./fixtures/native-formal-types/O2g2.luauc',import.meta.url));
  const on = decompile(fixture), off = decompile(fixture,{typeAnnotations:'off'});
  if (!on.ok || !off.ok) throw new Error('fixture decodes');
  expect(on.source).toMatch(/function object:read\(at: number\?, active: boolean, other: \{ \[any\]: any \}\)/);
  expect(on.source).toMatch(/function (?:object\.)?index\(first: string, count: number\)/);
  expect(off.source).not.toMatch(/: (?:number|string|boolean)\b/);
});

it('ignores incompatible formal layout and truncated pools without guessing',()=>{
  const value = (typeInfo: number[],numParams=1)=>({typeInfo:Uint8Array.from(typeInfo),numParams} as Prototype);
  expect(nativeFormalTypes(value([3,0,0,5,1,130]),3)).toEqual(['number?']);
  expect(nativeFormalTypes(value([5,1,3]),1)).toEqual(['string']);
  expect(nativeFormalTypes(value([3,1,0,5,1,2]),3)).toBeUndefined();
  expect(nativeFormalTypes(value([3,0,0,5,1,2],3),3)).toBeUndefined();
  expect(nativeFormalTypes(value([3,0,0,5,1,7]),3)).toEqual(['userdata']);
  expect(nativeFormalTypes(value([3,0,0,5,1,64]),3)).toBeUndefined();
  expect(nativeFormalTypes(value([0xff,0xff,0xff,0xff,0xff,0,0]),3)).toBeUndefined();
});

it('does not invent formal annotations when native typed records prove the signature absent',()=>{
  const bin = (profile:string)=>readFileSync(new URL(`./fixtures/native-signature-presence/${profile}.luauc`,import.meta.url));
  const typed = decompile(bin('O0g2+t1+y1')), untyped = decompile(bin('O0g2'));
  if (!typed.ok || !untyped.ok) throw new Error('fixtures decode');
  expect(typed.source).toMatch(/function plain\(x\)/);
  expect(typed.source).toMatch(/function explicitlyTyped\(x: number\)/);
  // Without metadata coverage an absent payload is not proof. Retain the
  // useful heuristic for ordinary bytecode instead of globally disabling it.
  expect(untyped.source).toMatch(/function plain\(x: number\)/);
  expect(untyped.source).toMatch(/function explicitlyTyped\(x: number\)/);
});

it('keeps inferred local presentation only when it does not contradict the proven raw lexical slot',()=>{
  const read = (profile:string)=>readFileSync(new URL(`./fixtures/native-local-capture-types/local-${profile}.luauc`,import.meta.url));
  const typed = decompile(read('O0g2+t1+y1')), ordinary = decompile(read('O0g2'));
  if(!typed.ok || !ordinary.ok) throw new Error('fixtures decode');
  expect(typed.source).toMatch(/^local Players = game:GetService\("Players"\)/m);
  expect(typed.source).toMatch(/^ +local Players: Players = game:GetService\("Players"\)/m);
  expect(ordinary.source).toMatch(/^local Players: Players = game:GetService\("Players"\)/m);
});

it('keeps the any tag of a captured service without debug local names',()=>{
  const read = (profile:string)=>readFileSync(new URL(`./fixtures/native-local-capture-types/local-${profile}.luauc`,import.meta.url));
  const typed = decompile(read('O0g1+t1+y1')), ordinary = decompile(read('O0g1'));
  if(!typed.ok || !ordinary.ok) throw new Error('fixtures decode');
  expect(typed.source).toMatch(/^local Players = game:GetService\("Players"\)/m);
  // Same spelling, inner scope, but its userdata tag is not any.
  expect(typed.source).toMatch(/^ +local Players: Players = game:GetService\("Players"\)/m);
  expect(ordinary.source).toMatch(/^local Players: Players = game:GetService\("Players"\)/m);
});

it('uses native table-allocation provenance only for the tagged captured slot',()=>{
  const read = (profile:string)=>readFileSync(new URL(`./fixtures/native-captured-table-types/table-${profile}.luauc`,import.meta.url));
  const typed = decompile(read('O0g2+t1+y1')), ordinary = decompile(read('O0g2'));
  if(!typed.ok || !ordinary.ok) throw new Error('fixtures decode');
  expect(typed.source).toContain('local typed: { [any]: any } = {}');
  expect(typed.source).toContain('local plain = {}');
  expect(typed.source).not.toMatch(/local (?:plain|idle):/);
  expect(ordinary.source).toContain('local typed = {}');
});

it('validates raw live ranges but resolves closure PCs in the normalized layout',async()=>{
  const {writeBytecode,abc,ad}=await import('../src/decode/BytecodeWriter.ts');
  const {decodeBytecode}=await import('../src/decode/Decoder.ts');
  const {normalizeControlFlow}=await import('../src/decode/NormalizeControlFlow.ts');
  const {Opcode}=await import('../src/decode/Opcode.ts');
  const {chunk,block}=await import('../src/ast/Ast.ts');
  for(const rangeEnd of [16,50]) {
    const bytes=writeBytecode({
      maxStackSize:4,numParams:0,numUpvalues:0,
      typeInfo:Uint8Array.from([0,0,1,15,0,0,rangeEnd]),
      children:[{maxStackSize:2,numUpvalues:0,numParams:1,instructions:[abc(Opcode.RETURN,0,2)]}],
      instructions:[...Array(16).fill(abc(Opcode.NOP,0,0)),ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)],
    },{version:6,typesVersion:3});
    const {module:raw}=decodeBytecode(bytes), layout=normalizeControlFlow(raw);
    const owner=layout.prototypes[layout.mainProtoId]!;
    expect(owner.code.length).toBeLessThan(16);
    const creation=owner.instructions.find(i=>i.opcode===Opcode.NEWCLOSURE)!;
    const fn={kind:'function-decl' as const,local:true,name:'test',params:['p'],paramTypes:['string'],
      isVararg:false,body:block(),creationSite:{ownerProtoId:owner.id,pc:creation.pc}};
    annotateNativeFormals(chunk([fn]),layout,raw);
    expect(fn.paramTypes).toEqual(rangeEnd===16?undefined:['string']);
  }
});

it('keeps the native type on slot zero when stripped names suggest colon syntax',()=>{
  const file = (profile:string)=>readFileSync(new URL(`./fixtures/native-typed-receiver/${profile}.luauc`,import.meta.url));
  const g1 = decompile(file('O0g1+t1+y1')), g2 = decompile(file('O0g2+t1+y1'));
  const off = decompile(file('O0g1+t1+y1'),{typeAnnotations:'off'});
  if (!g1.ok || !g2.ok || !off.ok) throw new Error('fixtures decode');
  expect(g1.source).toMatch(/function \w+\.Wrap\(self: userdata\)/);
  expect(g1.source).toMatch(/return self:Ping\(\)/);
  expect(g1.source).toMatch(/function \w+:Keep\(\w+: number\)/);
  expect(g2.source).toContain('function Methods.Wrap(handle: userdata)');
  expect(off.source).not.toContain('self: userdata');
});

it.each(['scalar capture','parallel results','no capture','expired range'] as const)(
  'requires an exact captured scalar call writer when the declaration was rematerialized (%s)', async variant => {
    const {writeBytecode,abc}=await import('../src/decode/BytecodeWriter.ts');
    const {decodeBytecode}=await import('../src/decode/Decoder.ts');
    const {normalizeControlFlow}=await import('../src/decode/NormalizeControlFlow.ts');
    const {Opcode}=await import('../src/decode/Opcode.ts');
    const {chunk,block,ident}=await import('../src/ast/Ast.ts');
    const {preserveNativeCapturedLocals}=await import('../src/reconstruct/NativeFormalTypes.ts');
    const {module:raw}=decodeBytecode(writeBytecode({
      maxStackSize:3,numParams:1,numUpvalues:0,
      typeInfo:Uint8Array.from([0,0,1,15,0,12,variant==='expired range'?1:2]),
      instructions:[...Array(12).fill(abc(Opcode.NOP,0,0)),
        abc(Opcode.CALL,0,1,variant==='parallel results'?3:2),abc(Opcode.RETURN,0,2)],
    },{version:6,typesVersion:3}));
    const normal=normalizeControlFlow(raw), owner=normal.prototypes[normal.mainProtoId]!;
    const call=owner.instructions.find(i=>i.opcode===Opcode.CALL)!;
    expect(call.originalPc??call.pc).toBe(12);
    const local={kind:'local' as const,names:['value'],types:['TweenInfo'],
      values:[{kind:'call' as const,callee:ident('factory'),args:[],open:false,
        evaluation:{ownerProtoId:owner.id,pc:call.pc,operandPcs:[]}}]};
    const use={kind:'return' as const,values:[ident('value')]};
    const root=chunk([local,variant==='no capture'?use:{
      kind:'function-decl',local:true,name:'reader',params:[],isVararg:false,body:block([use]),
    }]);
    preserveNativeCapturedLocals(root,raw,normal);
    expect(local.types[0]).toBe(variant==='scalar capture'?undefined:'TweenInfo');
  },
);
