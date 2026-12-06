import {expect, it} from 'vitest';
import {NameAllocator} from '../src/reconstruct/Naming.ts';

it('allocates the first available suffix despite sparse reservations and numeric roots', () => {
  const names = new NameAllocator(['value', 'value3', 'value22']);
  expect([names.take('value'), names.take('value'), names.take('value2')])
    .toEqual(['value2', 'value4', 'value23']);
});

it('replays allocations after nested speculative rollbacks without skipping released suffixes', () => {
  const names = new NameAllocator(['value']);
  const outer = names.snapshot();
  expect(names.take('value')).toBe('value2');
  const inner = names.snapshot();
  expect(names.take('value')).toBe('value3');
  names.restore(inner);
  expect(names.take('value')).toBe('value3');
  names.restore(outer);
  expect(names.take('value')).toBe('value2');
  names.restore(inner);
  expect(names.take('value')).toBe('value3');
});

it('keeps deterministic names through a long collision sequence', () => {
  const names = new NameAllocator();
  expect(names.take('value')).toBe('value');
  for (let suffix = 2; suffix <= 4000; suffix++) expect(names.take('value')).toBe(`value${suffix}`);
});
it('keeps preferred function names available until their owner claims them',()=>{
  const names=new NameAllocator([],new Set(['result','result2']));
  expect(names.reserve('result')).toBe('result3');
  expect(names.claim('result')).toBe('result');
  expect(names.claim('result2')).toBe('result2');
});
it('retains preferred-name protection across speculative rollback',()=>{
  const names=new NameAllocator([],new Set(['result']));
  const snapshot=names.snapshot();
  expect(names.claim('result')).toBe('result');
  names.restore(snapshot);
  expect(names.reserve('result')).toBe('result2');
  expect(names.claim('result')).toBe('result');
});

it('restores shared scratch symbols after an alternate speculative path', () => {
  const parent = new NameAllocator([], [], new NameAllocator());
  const child = new NameAllocator(parent);
  const initial = parent.snapshot();
  expect(parent.reserve('value')).toBe('value');
  const keepValue = parent.snapshot();
  parent.restore(initial);
  expect(parent.reserve('item')).toBe('item');
  parent.restore(keepValue);
  expect(child.reserve('value')).toBe('value2');
  expect(child.reserve('item')).toBe('item');
});

it('replays suffixes skipped by a capture in a different function', () => {
  const root = new NameAllocator([], [], new NameAllocator());
  root.reserve('value');
  const first = new NameAllocator(root);
  first.protectCapture('value2');
  expect(first.reserve('value')).toBe('value3');
  const second = new NameAllocator(root);
  const checkpoint = second.snapshot();
  const next = second.reserve('value');
  second.restore(checkpoint);
  expect(second.reserve('value')).toBe(next);
});

it("rewinds nested probes, shared suffixes and declaration ownership independently", () => {
  const outer = new NameAllocator([], [], new NameAllocator());
  const child = new NameAllocator(outer);
  expect(outer.reserve("value")).toBe("value");
  outer.markDeclared("value");
  const before = outer.checkpoint();
  expect(outer.reserve("value")).toBe("value2");
  outer.markDeclared("value2");
  const nested = child.checkpoint();
  expect(child.reserve("value")).toBe("value3");
  child.markDeclared("value3");
  child.protectCapture("reserved");
  child.restoreCheckpoint(nested);
  expect(child.declaredLocals.size).toBe(0);
  expect(child.isUsed("reserved")).toBe(true);
  expect(child.reserve("value")).toBe("value3");
  child.restoreCheckpoint(nested);
  outer.restoreCheckpoint(before);
  expect([...outer.declaredLocals]).toEqual(["value"]);
  expect(outer.stems.has("value2")).toBe(false);
  expect(outer.reserve("value")).toBe("value2");
  outer.restoreCheckpoint(before);
  expect(outer.reserve("value")).toBe("value2");
});
