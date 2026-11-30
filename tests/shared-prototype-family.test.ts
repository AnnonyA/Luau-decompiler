import {expect, it} from 'vitest';
import {encodeE} from '../src/decode/Opcode.ts';
import {sharedPrototypeFamily} from '../src/reconstruct/SharedPrototypeFamily.ts';
import {abc, ad, CaptureType, decode, Opcode, proto} from './helpers.ts';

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
