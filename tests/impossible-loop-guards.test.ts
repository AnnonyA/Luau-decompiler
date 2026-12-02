import {block,chunk,ident,lit,type Expression,type Statement} from '../src/ast/Ast.js';
import {removeImpossibleLoopGuards} from '../src/reconstruct/ImpossibleLoopGuards.js';
import {expect,it} from 'vitest';

const neg=(argument:Expression):Expression=>({kind:'unary',op:'not',argument});
const effect:Statement={kind:'expression-stmt',expression:{kind:'call',callee:ident('trace'),args:[lit('observed')],open:false}};
const condition=(test:Expression, statements:Statement[]):Statement=>({kind:'if',test,consequent:block(statements),branches:[]});
const transfer=(test:Expression):Statement=>condition(test,[{kind:'continue'}]);
const live=(inner:Statement[],outer:Expression={kind:'binary',op:'and',left:neg(ident('flag')),right:{kind:'call',callee:ident('probe'),args:[],open:false}})=>chunk([
  {kind:'function-decl',local:true,name:'run',params:['flag'],isVararg:false,body:block([
    {kind:'numeric-for',name:'i',start:lit(1),stop:lit(2),body:block([condition(outer,inner)])},
  ])},
]);

it('removes a pure impossible transfer without moving the outer probe',()=>{
  const original=live([transfer(ident('flag')),effect]);
  const result=removeImpossibleLoopGuards(original);
  expect(result).toEqual(live([effect]));
  expect(original).toEqual(live([transfer(ident('flag')),effect]));
});
it('preserves a transfer that may observe a distinct, mutable, captured, or global cell',()=>{
  const shadows=live([{kind:'local',names:['flag'],values:[lit(true)]},transfer(ident('flag')),effect]);
  const changed=live([{kind:'assign',targets:[ident('flag')],values:[lit(true)]},transfer(ident('flag')),effect]);
  const captured=live([{kind:'function-decl',local:true,name:'read',params:[],isVararg:false,
    body:block([{kind:'return',values:[ident('flag')]}])},transfer(ident('flag')),effect]);
  const global=live([transfer(ident('publicFlag')),effect],neg(ident('publicFlag')));
  for(const tree of [shadows,changed,captured,global])expect(removeImpossibleLoopGuards(tree)).toBe(tree);
});
it('does not discard an effectful test or infer both arms from the wrong short-circuit operator',()=>{
  const check={kind:'call' as const,callee:ident('check'),args:[],open:false};
  const dynamic=live([transfer({kind:'binary',op:'and',left:check,right:ident('flag')}),effect]);
  const either=live([transfer(ident('flag')),effect],{kind:'binary',op:'or',left:neg(ident('flag')),right:check});
  for(const tree of [dynamic,either])expect(removeImpossibleLoopGuards(tree)).toBe(tree);
});

it('retains a proved guard as an elseif and never repeats its effectful outer probe',()=>{
  const input=live([transfer(ident('flag')),effect]);
  const fn=input.body.statements[0]!;
  if(fn.kind!=='function-decl')throw new Error('fixture');
  const loop=fn.body.statements[0]!;
  if(loop.kind!=='numeric-for')throw new Error('fixture');
  const guard=loop.body.statements[0]!;
  if(guard.kind!=='if')throw new Error('fixture');
  guard.alternate=block([{kind:'expression-stmt',expression:{kind:'call',callee:ident('trace'),args:[lit('alternate')],open:false}}]);
  const next=removeImpossibleLoopGuards(input);
  const rewritten=JSON.stringify(next);
  expect(rewritten).not.toContain('"continue"');
  expect(rewritten.match(/"name":"probe"/g)).toHaveLength(1);
  expect(rewritten).toContain('"branches":[{"test":{"kind":"unary","op":"not","argument":{"kind":"identifier","name":"flag"}}');
});
