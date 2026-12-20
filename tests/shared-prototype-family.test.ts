import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {encodeE} from '../src/decode/Opcode.ts';
import {sharedPrototypeFamily} from '../src/reconstruct/SharedPrototypeFamily.ts';
import {abc, ad, CaptureType, compile, decode, Opcode, proto} from './helpers.ts';

const capture = abc(Opcode.CAPTURE, CaptureType.UPVAL, 0);
const create = () => [ad(Opcode.NEWCLOSURE, 0, 0), capture];

function family(leaf: number[], level?: number[]) {
  // Two creations of the same prototype at each level. Thirteen prototypes
  // represent 8191 unshared source bodies; each creation remains independent.
  let node = proto({numUpvalues: 1, instructions: leaf});
  for (let depth = 0; depth < 12; depth++) node = proto({
    numUpvalues: 1, children: [node],
    instructions: depth === 0 && level ? level : [
      ...create(), abc(Opcode.CALL, 0, 1, 2),
      ...create(), abc(Opcode.CALL, 0, 1, 2), abc(Opcode.RETURN, 0, 2),
    ],
  });
  const input = proto({children: [node], instructions: [
    ad(Opcode.LOADN, 0, 4), ad(Opcode.NEWCLOSURE, 1, 0),
    abc(Opcode.CAPTURE, CaptureType.REF, 0), abc(Opcode.RETURN, 1, 2),
  ]});
  const {module} = decode(input);
  const root = module.prototypes[module.prototypes[module.mainProtoId]!.childProtoIds[0]!]!;
  return sharedPrototypeFamily(module, root);
}

const get = abc(Opcode.GETUPVAL, 1, 0);
const load = ad(Opcode.LOADN, 2, 5);
const add = abc(Opcode.ADD, 0, 1, 2);
const store = abc(Opcode.SETUPVAL, 0, 0);
const ret = abc(Opcode.RETURN, 0, 2);

it('accepts a loaded constant operand with no arithmetic rewrite', () => {
  expect(family([get, load, add, store, ret])).toHaveLength(13);
  expect(family([get, ad(Opcode.LOADN, 3, 5), abc(Opcode.MOVE, 2, 3), add, store, ret])).toHaveLength(13);
});

it('follows an acyclic shuffled path, not physical instruction order', () => {
  // Execution order: 0 → 4 → 5 → 6 → 1 → 2 → 3.
  expect(family([ad(Opcode.JUMP, 0, 3), add, store, ret,
    get, load, ad(Opcode.JUMP, 0, -6)])).toHaveLength(13);
});

it('rejects unknown and overwritten numeric operands', () => {
  expect(family([get, add, store, ret])).toBeUndefined();
  expect(family([get, load, abc(Opcode.GETUPVAL, 2, 0), add, store, ret])).toBeUndefined();
});

it('rejects a fresh closure as an arithmetic operand', () => {
  const leaf = [get, load, add, ret];
  for (const operands of [[0, 2], [2, 0]] as const) {
    expect(family(leaf, [...create(), load, abc(Opcode.ADD, 1, operands[0], operands[1]),
      ...create(), abc(Opcode.CALL, 0, 1, 2), ret])).toBeUndefined();
  }
});

it('rejects cyclic, conditional, and interruptible jumps and skipped blocks', () => {
  expect(family([ad(Opcode.JUMP, 0, -1), get, load, add, ret])).toBeUndefined();
  expect(family([get, ad(Opcode.JUMPIF, 1, 1), load, add, ret])).toBeUndefined();
  expect(family([encodeE(Opcode.JUMPX, 0), get, load, add, ret])).toBeUndefined();
  expect(family([ad(Opcode.JUMP, 0, 1), get, load, add, ret])).toBeUndefined();
});

// Child ids are serialized in postorder. The same constant is loaded twice
// in every frame; the graph has 13 prototypes but over 4,000 source paths.
function mixed(options: {seed?: number; after?: number[]; beforeReturn?: number[];
  childCapture?: number; foreign?: boolean; escapingChild?: boolean} = {}) {
  let node = proto({numUpvalues: 1, instructions: [get,load,add,store,ret]});
  for (let depth = 0; depth < 12; depth++) {
    const step = [ad(Opcode.DUPCLOSURE,0,0), options.childCapture ?? capture, abc(Opcode.CALL,0,1,2)];
    node = proto({numUpvalues:1, children:[node], constants:[{kind:'closure',protoId:depth}],
      instructions: [...step,...step, ...(options.escapingChild && depth===0 ?
        [ad(Opcode.DUPCLOSURE,0,0),capture] : []), abc(Opcode.RETURN,0,2)]});
  }
  const main=proto({children:[node], instructions:[
    options.seed ?? ad(Opcode.LOADN,0,4), ad(Opcode.NEWCLOSURE,1,0), abc(Opcode.CAPTURE,CaptureType.REF,0),
    ...(options.after ?? []), abc(Opcode.MOVE,2,1), abc(Opcode.CALL,2,1,2), ...(options.beforeReturn ?? []),
    abc(Opcode.RETURN,2,2),
  ]});
  if(options.foreign) main.children!.push(proto({numUpvalues:0,constants:[{kind:'closure',protoId:2}],
    instructions:[abc(Opcode.RETURN,0,1)]}));
  const {module}=decode(main);
  const root=module.prototypes[module.prototypes[module.mainProtoId]!.childProtoIds[0]!]!;
  return {module,root,main};
}

it('factors constant child code only with a closed numeric root-cell and nonescaping calls',()=>{
  const {module,root}=mixed();
  expect(sharedPrototypeFamily(module,root)).toBeUndefined();
  expect(sharedPrototypeFamily(module,root,1)).toBeUndefined();
  expect(sharedPrototypeFamily(module,root,0)).toHaveLength(13);
});

it('refuses a mixed family when identity, arguments or the forwarded cell can be observed',()=>{
  for(const options of [
    {seed: abc(Opcode.LOADNIL,0)},
    {after:[abc(Opcode.LOADNIL,0)]},
    {after:[abc(Opcode.CALL,3,0,2)]},
    {beforeReturn:[abc(Opcode.MOVE,2,1)]},
    {childCapture:abc(Opcode.CAPTURE,CaptureType.VAL,0)},
    {foreign:true}, {escapingChild:true},
  ]) {
    const {module,root}=mixed(options);
    expect(sharedPrototypeFamily(module,root,0)).toBeUndefined();
  }
});

it('emits one bounded factory family and preserves repeated scalar updates', () => {
  const {main} = mixed();
  const result = decompile(compile(main), {opcodeEncoding:'official', includeDisassembly:false});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/\.create\d+/);
  expect(result.source.length).toBeLessThan(16_384);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (vm) {
    const dir = mkdtempSync(join(tmpdir(), 'luvex-private-family-'));
    try {
      const path = join(dir, 'witness.luau');
      writeFileSync(path, 'print((function()\n' + result.source + '\nend)())\n');
      // 2^12 calls add five to the shared cell initially set to four.
      expect(execFileSync(vm, [path], {encoding:'utf8',timeout:5000}).trim()).toBe('20484');
    } finally { rmSync(dir, {recursive:true,force:true}); }
  }
}, 30_000);
