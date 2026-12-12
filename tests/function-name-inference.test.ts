import {expect, it} from 'vitest';
import {block, chunk, ident, lit, type Expression, type Statement} from '../src/ast/Ast.ts';
import {analyzeBindings, createReadOnlyBindingEpoch, summarizeBindings} from '../src/analysis/Bindings.ts';
import {inferHumanNames} from '../src/reconstruct/NameInference.ts';
import {styleLocalNames} from '../src/reconstruct/NameStyle.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';
import {NameAllocator} from '../src/reconstruct/Naming.ts';
import {reconstructFunction} from '../src/reconstruct/Reconstructor.ts';
import {abc, decode, Opcode, proto, ret} from './helpers.ts';

const named = (name: string, statements: Statement[]): Statement => ({
  kind: 'function-decl', local: true, name, params: [], isVararg: false, body: block(statements),
});
const returns = (...values: Expression[]): Statement => ({kind: 'return', values});

it.each([false, true])('keeps an outer parameter distinct from a method receiver (transitive=%s)', transitive => {
  const reads = returns(ident('arg'), ident('self'));
  const method: Statement = {kind: 'function-decl', local: false, name: 'T:read', params: [], isVararg: false,
    body: block(transitive ? [named('reader', [reads]), returns(ident('reader'))] : [reads])};
  const output = inferHumanNames(chunk([{kind: 'function-decl', local: true, name: 'setSelf', params: ['arg'],
    isVararg: false, body: block([method])}]), {workingNames: new Set(['arg']), foldSingleUseTemps: false});
  const {bindings, globals} = analyzeBindings(output.body);
  const parameter = bindings.find(binding => binding.declarationIndex === 0)!;
  const receiver = bindings.find(binding => binding.declaration.kind === 'function-decl' &&
    binding.declaration.name === 'T:read' && binding.name === 'self')!;
  expect(parameter.captured).toBe(true);
  expect(parameter.reads).toHaveLength(1);
  expect(receiver.reads).toHaveLength(1);
  const statement = parameter.reads[0]!.statement;
  expect(statement.kind === 'return' && statement.values).toEqual([parameter.reads[0]!.node, receiver.reads[0]!.node]);
  expect(globals).toEqual(new Set(['T']));
});

it.each(['declaration', 'expression'] as const)('keeps an uncaptured ancestor name available inside a function %s', form => {
  const body = block([named('decode', [returns(lit(2))]), returns(ident('decode'))]);
  const factory: Statement = form === 'declaration'
    ? named('factory', body.statements)
    : {kind: 'local', names: ['factory'], values: [{kind: 'function-expr', params: [], isVararg: false, body}]};
  const output = inferHumanNames(chunk([
    named('decode', [returns(lit(1))]), factory, returns(ident('decode'), ident('factory')),
  ]), {foldSingleUseTemps: false});
  expect(analyzeBindings(output.body).bindings.filter(binding => binding.name === 'decode')).toHaveLength(2);
  expect(analyzeBindings(output.body).globals).toEqual(new Set());
});

it('preserves transitive captured cells when inference renames a generated outer local', () => {
  const output = inferHumanNames(chunk([
    {kind: 'local', names: ['value'], values: [{kind: 'property', object: ident('record'), name: 'Count'}]},
    named('factory', [
      {kind: 'local', names: ['count'], values: [lit(2)]},
      named('read', [returns(ident('value'), ident('count'))]),
      returns(ident('read')),
    ]),
    returns(ident('factory')),
  ]), {foldSingleUseTemps: false});
  const analysis = analyzeBindings(output.body);
  expect(analysis.globals).toEqual(new Set(['record']));
  const outer = analysis.bindings.find(binding => binding.declaration === output.body.statements[0])!;
  expect(outer.captured).toBe(true);
  expect(outer.reads).toHaveLength(1);
  expect(analysis.bindings.filter(binding => binding.captured && binding.name.startsWith('count'))).toHaveLength(2);
});

it('applies a tuple result hint to its own binding when a sibling reuses the working name', () => {
  const ast = chunk([
    named('first', [{kind: 'local', names: ['result'], values: [lit(1)]}, returns(ident('result'))]),
    named('second', [
      {kind: 'local', names: ['callback', 'result'], values: [{kind: 'call', callee: ident('makeAccumulator'), args: [], open: false}]},
      returns(ident('callback'), ident('result')),
    ]),
  ]);
  const output = printLuau(inferHumanNames(ast, {foldSingleUseTemps: false}));
  expect(output).toContain('local result = 1');
  expect(output).toContain('local accumulator, stats = makeAccumulator()');
});

it.each([{generatedNames: 'compact'}, {nameCasing: 'PascalCase'}] as const)(
  'keeps the debug name of a function assigned to an existing captured cell with %j', options => {
    const ast = chunk([
      {kind: 'local', names: ['decode'], values: []},
      named('read', [returns(ident('decode'))]),
      {kind: 'assign', targets: [ident('decode')], values: [
        {kind: 'function-expr', params: [], isVararg: false, debugName: 'decode', body: block([returns(ident('decode'))])},
      ]},
      returns(ident('read')),
    ]);
    const output = styleLocalNames(ast, options);
    expect(printLuau(output)).toContain('function decode()');
    const binding = analyzeBindings(output.body).bindings.find(item => item.name === 'decode')!;
    expect(binding.captured).toBe(true);
    expect(binding.reads).toHaveLength(2);
    expect(binding.writes).toHaveLength(1);
  },
);

it('reserves all free capture-expression identifiers without reserving nested bindings or field labels', () => {
  const names = ['owner', 'key', 'free', 'bound', 'localValue', 'field'];
  const {module} = decode(proto({
    numParams: names.length, numUpvalues: 1, upvalueNames: ['capture'],
    locals: names.map((name, register) => ({name, register, startPc: 0, endPc: 2})),
    instructions: [abc(Opcode.GETUPVAL, 6, 0), abc(Opcode.RETURN, 0, 8)],
  }));
  const capture: Expression = {kind: 'table', fields: [
    {name: 'field', value: {kind: 'index', table: {kind: 'property', object: ident('owner'), name: 'bound'}, key: ident('key')}},
    {value: {kind: 'function-expr', params: ['bound'], isVararg: false, body: block([
      {kind: 'local', names: ['localValue'], values: [lit(1)]},
      returns(ident('free'), ident('bound'), ident('localValue')),
    ])}},
  ]};
  const fn = reconstructFunction(module, module.prototypes[module.mainProtoId]!, {
    allocator: new NameAllocator(), captures: new Map([[0, {expression: capture, mutable: false}]]),
  });
  expect(fn.params).toEqual(['owner2', 'key2', 'free2', 'bound', 'localValue', 'field']);
  expect(analyzeBindings(block([returns({kind: 'function-expr', params: fn.params, isVararg: false, body: fn.body})])).globals)
    .toEqual(new Set(['owner', 'key', 'free']));
});

it('reserves fallback upvalue names when reconstructing a prototype without parent context', () => {
  const {module} = decode(proto({numParams: 1, numUpvalues: 1, upvalueNames: ['value'],
    instructions: [abc(Opcode.GETUPVAL, 1, 0), abc(Opcode.RETURN, 0, 3)]}));
  const fn = reconstructFunction(module, module.prototypes[module.mainProtoId]!);
  expect(fn.params).toEqual(['value2']);
});

it('starts a child from immutable reservations, independent of parent allocations and rollbacks', () => {
  const {module} = decode(proto({numParams: 1, instructions: [ret()]}));
  const allocator = new NameAllocator(['value2'], ['value3']);
  const snapshot = allocator.snapshot();
  expect(allocator.reserve('value')).toBe('value');
  const reconstruct = () => reconstructFunction(module, module.prototypes[module.mainProtoId]!, {allocator, captures: new Map()}).params;
  expect(reconstruct()).toEqual(['value']);
  expect(reconstruct()).toEqual(['value']);
  allocator.restore(snapshot);
  expect(reconstruct()).toEqual(['value']);
  expect(allocator.reserve('value')).toBe('value');
});

const valueLocal = (name: string, value: Expression): Statement => ({kind: 'local', names: [name], values: [value]});
const ownedTable = (value: Expression): Expression => ({kind: 'table', fields: [{name: 'value', value}]});
const emitTable = (name: string): Statement => ({
  kind: 'expression-stmt', expression: {kind: 'call', callee: ident('emit'), args: [ident(name)], open: false},
});

it('inlines several owned tables that read the same stable scalar local', () => {
  const output = printLuau(inferHumanNames(chunk([
    valueLocal('stableScalar', lit(11)),
    valueLocal('tmp', ownedTable(ident('stableScalar'))),
    valueLocal('tmp2', ownedTable(ident('stableScalar'))),
    emitTable('tmp'), emitTable('tmp2'),
  ])));
  expect(output.match(/emit\(\{ value = stableScalar \}\)/g)).toHaveLength(2);
});

it('does not move an owned-table read past a same-name local', () => {
  const output = inferHumanNames(chunk([
    valueLocal('stableScalar', lit(11)),
    valueLocal('tmp', ownedTable(ident('stableScalar'))),
    valueLocal('stableScalar', lit(22)),
    emitTable('tmp'), returns(ident('stableScalar')),
  ]));
  const bindings = analyzeBindings(output.body).bindings;
  const scalars = bindings.filter(({declaration:d}) => d.kind === 'local' &&
    d.values[0]?.kind === 'literal' && (d.values[0].value === 11 || d.values[0].value === 22));
  expect(scalars).toHaveLength(2);
  expect(scalars[0]!.reads[0]!.statement.kind).toBe('local');
  expect(scalars[1]!.reads[0]!.statement.kind).toBe('return');
});

it('indexes only the next overwrite before a read or side-effect barrier in a wide block', () => {
  const local = (name: string, value: number): Statement => ({kind: 'local', names: [name], values: [lit(value)]});
  const assign = (name: string, value: Expression): Statement => ({kind: 'assign', targets: [ident(name)], values: [value]});
  const call = (name: string, ...args: Expression[]): Expression => ({kind: 'call', callee: ident(name), args, open: false});
  const barrier: Statement = {kind: 'expression-stmt', expression: call('observe', ident('tmp2'))};
  const output = printLuau(inferHumanNames(chunk([
    local('tmp1', 91234), local('tmp2', 91235), local('tmp3', 91236),
    ...Array.from({length: 136}, (_, index) => local(`bridge${index}`, index)),
    assign('tmp1', call('writeValue')),
    barrier,
    assign('tmp2', lit(221)),
    assign('tmp3', call('readValue', ident('tmp3'))),
    returns(ident('tmp1'), ident('tmp2'), ident('tmp3')),
  ])));
  expect(output).not.toContain('91234');
  expect(output).toContain('91235');
  expect(output).toContain('91236');
  expect(output.indexOf('writeValue()')).toBeLessThan(output.indexOf('observe('));
  expect(output.indexOf('observe(')).toBeLessThan(output.indexOf('readValue('));
});

it('keeps table receivers and nested callee operands while inlining neighboring arguments', () => {
  const call = (callee: Expression, args: Expression[]): Expression => ({kind: 'call', callee, args, open: false});
  const method: Expression = {kind: 'method-call', object: ident('tmp2'), name: 'read', args: [], open: false};
  const selected: Expression = {kind: 'property', object: ident('tmp3'), name: 'read'};
  const ast = inferHumanNames(chunk([
    valueLocal('tmp1', ownedTable(lit(991))),
    valueLocal('tmp2', ownedTable(lit(992))),
    valueLocal('tmp3', ownedTable(lit(993))),
    valueLocal('tmp4', ownedTable(lit(994))),
    {kind: 'expression-stmt', expression: call(ident('emit'), [
      ident('tmp1'), method, call(selected, []), ident('tmp4'),
    ])},
  ]));
  const source = printLuau(ast);
  expect(source).not.toMatch(/local .*value = 99[14]/);
  expect(source).toMatch(/local .*value = 992/);
  expect(source).toMatch(/local .*value = 993/);
  expect(source).toMatch(/emit\(\{ value = 991 \}, .*:read\(\), .*\.read\(\), \{ value = 994 \}\)/);
});

it('does not inline owned tables into cached assignment targets',()=> {
 const property=(name:string):Expression=>({kind:'property',object:ident(name),name:'value'});
 const output=printLuau(inferHumanNames(chunk([
  valueLocal('tmp1',ownedTable(lit(971))),
  valueLocal('tmp2',ownedTable(lit(972))),
  valueLocal('tmp3',ownedTable(lit(973))),
  {kind:'assign',targets:[property('tmp1'),property('tmp2'),property('tmp3')],values:[lit(1),lit(2),lit(3)]},
 ])));
 expect(output.match(/local .*value = 97[123]/g)).toHaveLength(3);
 expect(output).toMatch(/\w+\.value, \w+\.value, \w+\.value = 1, 2, 3/);
});

it('keeps new initializer candidates after a table replaces a one-use alias', () => {
  const effect = (name: string): Expression => ({kind: 'call', callee: ident(name), args: [], open: false});
  const output = printLuau(inferHumanNames(chunk([
    valueLocal('tmp1', ownedTable(lit(491))),
    valueLocal('tmp2', ident('tmp1')),
    valueLocal('tmp3', effect('makeTagged')),
    {kind: 'expression-stmt', expression: effect('barrier')},
    emitTable('tmp2'), emitTable('tmp3'),
  ])));
  expect(output).toContain('emit({ value = 491 })');
  expect(output.match(/makeTagged\(\)/g)).toHaveLength(1);
  expect(output.indexOf('makeTagged()')).toBeLessThan(output.indexOf('barrier()'));
  expect(output.indexOf('barrier()')).toBeLessThan(output.indexOf('emit('));
});

it('summarizes ordered globals and transitive captures without treating depth zero or repeat locals as global', () => {
  const capturedRead = ident('outer');
  const condition = ident('done');
  const innerBody = block([returns(capturedRead, ident('self'), ident('g'))]);
  const methodBody = block([{kind: 'function-decl', local: true, name: 'inner', params: [],
    isVararg: false, body: innerBody}, returns(ident('inner'))]);
  const root = block([
    {kind: 'local', names: ['outer', 'self'], values: [ident('seed'), lit(false)]},
    {kind: 'repeat', test: condition, body: block([
      {kind: 'local', names: ['done'], values: [ident('check')]},
      {kind: 'assign', targets: [ident('out'), ident('outer')], values: [ident('done'), lit(true)]},
    ])},
    {kind: 'function-decl', local: false, name: 'T:read', params: [], isVararg: false, body: methodBody},
    returns(ident('done'), ident('self')),
  ]);
  const fullCaptures = new Map(), summaryCaptures = new Map();
  const full = analyzeBindings(root, fullCaptures);
  const summary = summarizeBindings(root, summaryCaptures);
  expect([...summary.globals]).toEqual(['seed', 'check', 'out', 'T', 'g', 'done']);
  expect([...summary.globalWrites]).toEqual(['out']);
  expect([...summary.globals]).toEqual([...full.globals]);
  expect([...summary.globalWrites]).toEqual([...full.globalWrites]);
  expect([...summaryCaptures.keys()]).toEqual([innerBody, methodBody]);
  for (const [body, names] of fullCaptures) expect([...summaryCaptures.get(body)]).toEqual([...names]);
  expect([...summaryCaptures.get(innerBody)]).toEqual(['outer', 'self']);
  expect([...summaryCaptures.get(methodBody)]).toEqual(['outer']);
  expect(full.bindings.find(binding => binding.name === 'done')?.reads[1]?.node).toBe(condition);
  expect(full.bindings.find(binding => binding.name === 'outer')?.reads[0]?.node).toBe(capturedRead);
});

it('shares a read-only binding snapshot only until the root block changes', () => {
  const firstRead = ident('left');
  const nextRead = ident('right');
  const first = block([valueLocal('left', lit(11)), returns(firstRead, ident('outside'))]);
  const next = block([valueLocal('right', lit(11)), returns(nextRead, ident('outside'))]);
  const epoch = createReadOnlyBindingEpoch();
  const original = epoch(first);
  expect(epoch(first)).toBe(original);
  expect(original.bindings[0]?.reads[0]?.node).toBe(firstRead);
  const rewritten = epoch(next);
  expect(rewritten).not.toBe(original);
  expect(rewritten.bindings[0]?.name).toBe('right');
  expect(rewritten.bindings[0]?.reads[0]?.node).toBe(nextRead);
  expect([...rewritten.globals]).toEqual(['outside']);
});
