import { expect, it } from 'vitest';
import { block, ident, lit, type Chunk } from '../src/ast/Ast.ts';
import { inferHumanNames } from '../src/reconstruct/NameInference.ts';
import { printLuau } from '../src/print/LuauPrinter.ts';

it('does not coalesce a late writer into a newer live accumulator',()=>{
  const ast:Chunk={kind:'chunk',body:block([
    {kind:'local',names:['result20'],values:[]},
    {kind:'if',test:ident('enabled'),consequent:block([
      {kind:'assign',targets:[ident('result20')],values:[lit(3)]},
    ]),branches:[],alternate:block([
      {kind:'assign',targets:[ident('result20')],values:[lit(7)]},
    ])},
    {kind:'local',names:['result21'],values:[lit(0)]},
    {kind:'numeric-for',name:'i',start:lit(1),stop:lit(2),body:block([
      {kind:'assign',targets:[ident('result20')],values:[
        {kind:'call',callee:ident('fetch'),args:[],open:false},
      ]},
    ])},
    {kind:'assign',targets:[ident('result21')],values:[
      {kind:'binary',op:'+',left:ident('result21'),right:lit(1)},
    ]},
    {kind:'return',values:[ident('result21')]},
  ])};
  const result=printLuau(inferHumanNames(ast),{indent:4});
  const lateWrite=result.match(/\b(\w+) = fetch\(\)/)?.[1];
  const returned=result.match(/\breturn (\w+)/)?.[1];
  expect(lateWrite).toBeDefined();
  expect(returned).toBeDefined();
  expect(lateWrite).not.toBe(returned);
});
