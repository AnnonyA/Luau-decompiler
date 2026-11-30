import {expect, it} from 'vitest';
import {analyzeBindings} from '../src/analysis/Bindings.ts';
import {block, chunk, ident, lit, type Expression, type Statement} from '../src/ast/Ast.ts';
import {boundLocalLifetimes} from '../src/reconstruct/LocalLifetimes.ts';

const local = (name: string, value: Expression): Statement => ({kind: 'local', names: [name], values: [value]});
const call = (name: string): Expression => ({kind: 'call', callee: ident(name), args: [], open: true});
const add = (left: Expression, right: Expression): Expression => ({kind: 'binary', op: '+', left, right});
const tell = (name: string): Statement => ({kind: 'expression-stmt', expression: call(name)});
const pressure = (): Statement[] => Array.from({length: 128}, (_, n) => local(`padding${n}`, lit(n)));

it('reuses scalar result storage without moving terms or effects under local pressure', () => {
  const statements: Statement[] = [local('sum0', add(call('initial'), lit(1)))];
  for (let i = 1; i <= 205; i++) {
    statements.push(tell(`before${i}`), local(`term${i}`, call(`compute${i}`)),
      local(`sum${i}`, add(ident(`sum${i - 1}`), ident(`term${i}`))));
  }
  statements.push({kind: 'return', values: [ident('sum205')]});
  const input = chunk(statements);
  const actual = boundLocalLifetimes(input, {foldSingleUseTemps: false});
  const bindings = analyzeBindings(actual.body).bindings;
  expect(bindings.filter(binding => /^sum\d+$/.test(binding.name)).map(binding => binding.name)).toEqual(['sum0']);
  expect(bindings.find(binding => binding.name === 'sum0')?.writes).toHaveLength(205);
  const activePeak = (items: Statement[], inherited = 0): number => {
    let active = inherited, peak = inherited;
    for (const item of items) {
      if (item.kind === 'local') active += item.names.length;
      peak = Math.max(peak, item.kind === 'do' ? activePeak(item.body.statements, active) : active);
    }
    return peak;
  };
  expect(activePeak(actual.body.statements)).toBeLessThanOrEqual(3);
  const flattenDo = (items: Statement[]): Statement[] => items.flatMap(
    item => item.kind === 'do' ? flattenDo(item.body.statements) : [item]);
  const output = flattenDo(actual.body.statements);
  expect(output).toEqual(statements.map(item => {
    if (item.kind !== 'local' || !/^sum[1-9]/.test(item.names[0]!)) {
      return item.kind === 'return' ? {...item, values: [ident('sum0')]} : item;
    }
    const right = (item.values[0] as Extract<Expression, {kind: 'binary'}>).right;
    return {kind: 'assign', targets: [ident('sum0')], values: [add(ident('sum0'), right)]};
  }));
  expect(input.body.statements.at(-1)).toEqual({kind: 'return', values: [ident('sum205')]});
});

it.each(['extra-read', 'write', 'capture', 'shadow', 'annotation', 'logical', 'open-previous'] as const)(
  'keeps separate slots when the first value has a %s constraint', constraint => {
    let first = local('first', constraint === 'open-previous' ? call('initial') : add(call('initial'), lit(1)));
    if (constraint === 'annotation' && first.kind === 'local') first = {...first, types: ['number']};
    const consumed: Expression = constraint === 'logical'
      ? {kind: 'binary', op: 'and', left: ident('first'), right: call('right')}
      : add(ident('first'), call('right'));
    const statements: Statement[] = [...pressure(), first];
    if (constraint === 'extra-read') statements.push({kind: 'expression-stmt',
      expression: {kind: 'call', callee: ident('observe'), args: [ident('first')], open: true}});
    if (constraint === 'write') statements.push({kind: 'assign', targets: [ident('first')], values: [lit(0)]});
    if (constraint === 'capture') statements.push({kind: 'function-decl', local: true, name: 'reader', params: [],
      isVararg: false, body: block([{kind: 'return', values: [ident('first')]}])});
    if (constraint === 'shadow') statements.push({kind: 'do', body: block([local('first', lit(0))])});
    statements.push(tell('before'), local('second', consumed), {kind: 'return', values: [ident('second')]});
    const out = boundLocalLifetimes(chunk(statements), {foldSingleUseTemps: false});
    expect(analyzeBindings(out.body).bindings.some(binding => binding.name === 'second')).toBe(true);
  });
