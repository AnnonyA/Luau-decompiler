import {expect,it} from "vitest";
import {block,ident,type Chunk,type Expression,type Statement} from "../src/ast/Ast.ts";
import {recoverCommonTerminalTails} from "../src/reconstruct/CommonTerminalTails.ts";

const literal = (value: number|null): Expression => ({kind:"literal",value});
const emit = (arg: Expression): Statement => ({kind:"expression-stmt",
  expression:{kind:"call",callee:ident("observe"),args:[arg],open:false}});
const assign = (name: string): Statement => ({kind:"assign",targets:[ident(name)],values:[ident("next")]});
const tail = (name: string, value: Expression): Statement[] => [
  {kind:"local",names:[name],values:[value]},emit(ident(name)),
  {kind:"return",values:[ident(name),literal(null),ident("next")]},
];
function fixture(inside: Expression, outside: Expression, prefix: Statement[] = [assign("first")]): Chunk {
  return {kind:"chunk",body:block([
    {kind:"local",names:["first","second"],values:[literal(1),literal(2)]},
    {kind:"if",test:ident("flag"),consequent:block([...prefix,...tail("inside",inside)]),branches:[]},
    ...tail("outside",outside),
  ])};
}

it("shares a duplicate continuation with alpha-equivalent locals and the same return arity",()=>{
  const source = fixture(ident("first"),ident("first"));
  const result = recoverCommonTerminalTails(source);
  expect(result.body.statements[1]).toMatchObject({consequent:{statements:[assign("first")]}});
  expect(result.body.statements.at(-1)).toEqual(tail("outside",ident("first")).at(-1));
  expect(source.body.statements[1]).not.toEqual(result.body.statements[1]);
});

it("does not merge tails that use different lexical operands",()=>{
  const source = fixture(ident("first"),ident("second"));
  expect(recoverCommonTerminalTails(source)).toBe(source);
});

it("does not expire an arm's live table or substitute a shadowed cell",()=>{
  const source = fixture(ident("second"),ident("second"),[
    {kind:"local",names:["first"],values:[{kind:"table",fields:[]}]},
    emit(ident("first")),
  ]);
  expect(recoverCommonTerminalTails(source)).toBe(source);
});
