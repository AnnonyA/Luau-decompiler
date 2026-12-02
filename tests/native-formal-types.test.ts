import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {nativeFormalTypes} from '../src/reconstruct/NativeFormalTypes.ts';
import type {Prototype} from '../src/decode/Prototype.ts';

it('prints only distinguishable native formals and keeps method slots aligned',()=>{
  const fixture = readFileSync(new URL('./fixtures/native-formal-types/O2g2.luauc',import.meta.url));
  const on = decompile(fixture), off = decompile(fixture,{typeAnnotations:'off'});
  if (!on.ok || !off.ok) throw new Error('fixture decodes');
  expect(on.source).toMatch(/function object:read\(at: number\?, active: boolean, other\)/);
  expect(on.source).toMatch(/function (?:object\.)?index\(first: string, count: number\)/);
  expect(off.source).not.toMatch(/: (?:number|string|boolean)\b/);
});

it('ignores incompatible formal layout and truncated pools without guessing',()=>{
  const value = (typeInfo: number[],numParams=1)=>({typeInfo:Uint8Array.from(typeInfo),numParams} as Prototype);
  expect(nativeFormalTypes(value([3,0,0,5,1,130]),3)).toEqual(['number?']);
  expect(nativeFormalTypes(value([5,1,3]),1)).toEqual(['string']);
  expect(nativeFormalTypes(value([3,1,0,5,1,2]),3)).toBeUndefined();
  expect(nativeFormalTypes(value([3,0,0,5,1,2],3),3)).toBeUndefined();
  expect(nativeFormalTypes(value([3,0,0,5,1,7]),3)).toBeUndefined();
  expect(nativeFormalTypes(value([0xff,0xff,0xff,0xff,0xff,0,0]),3)).toBeUndefined();
});
