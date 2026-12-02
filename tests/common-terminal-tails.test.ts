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

function ladder(secondValue: Expression, capture=false): Chunk {
  const tmp:Statement={kind:"local",names:["temporary"],values:[{kind:"table",fields:[]}]};
  const prefix = capture ? [
    tmp,emit({kind:"function-expr",params:[],isVararg:false,body:block([{kind:"return",values:[ident("temporary")]}])}),
  ] : [tmp,emit(ident("temporary"))];
  return {kind:"chunk",body:block([
    {kind:"local",names:["first","second"],values:[literal(1),literal(2)]},
    {kind:"if",test:ident("firstFlag"),consequent:block([...prefix,...tail("ownA",ident("first"))]),
      branches:[{test:ident("secondFlag"),body:block([emit(literal(24)),...tail("ownB",secondValue)])}]},
    emit(literal(90)),...tail("outside",ident("first")),
  ])};
}

it("shares a ladder tail without making the otherwise-only fallback unconditional",()=>{
  const source = ladder(ident("first"));
  const result = recoverCommonTerminalTails(source);
  expect(result.body.statements[1]).toMatchObject({kind:"local",names:["temporary"],values:[]});
  expect(result.body.statements[2]).toMatchObject({
    kind:"if",
    consequent:{statements:[{kind:"assign",targets:[ident("temporary")],values:[{kind:"table",fields:[]}]},emit(ident("temporary"))]},
    branches:[{body:{statements:[emit(literal(24))]}}],
    alternate:{statements:[emit(literal(90))]},
  });
  expect(result.body.statements.slice(-3)).toEqual(tail("outside",ident("first")));
  expect(source.body.statements[1]).toMatchObject({kind:"if"});
});

it("keeps ladder tails separate for captured arm-local values or different operands",()=>{
  for(const source of [ladder(ident("second")),ladder(ident("first"),true)])
    expect(recoverCommonTerminalTails(source)).toBe(source);
});

it("recognizes the same suffix after a collapsed early-return guard",()=>{
 const shared=tail("outer",ident("initial"));
 const once=(local:string):Statement=>({kind:"if",test:ident("probe"),branches:[],
   consequent:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("visit"),
     args:[ident(local)],open:false}}])});
 const early=once("initial") as Extract<Statement,{kind:"if"}>;
 const alreadySplit=once("initial");
 const source={kind:"chunk" as const,body:block([
   {kind:"if",test:ident("firstFlag"),consequent:block([
     {kind:"if",test:ident("early"),consequent:block([{kind:"return",values:[]}]),
       branches:[{test:early.test,body:early.consequent}]},
     ...tail("left",ident("initial")),
   ]),branches:[{test:ident("other"),body:block([emit(literal(1)),alreadySplit,...tail("right",ident("initial"))])}]},
   emit(literal(2)),once("initial"),...shared,
 ])};
 const result=recoverCommonTerminalTails(source);
 expect(result.body.statements[0]).toMatchObject({
   kind:"if",consequent:{statements:[{kind:"if",test:ident("early"),branches:[]}]},
   branches:[{body:{statements:[emit(literal(1))]}}],
   alternate:{statements:[emit(literal(2))]},
 });
 expect(result.body.statements[1]).toEqual(once("initial"));
 expect(result.body.statements.slice(-3)).toEqual(shared);
});

it("recovers a joined local when only an initializer differs and the uses are alpha-equivalent",()=>{
  const source = {kind:"chunk" as const,body:block([
    {kind:"if",test:ident("flag"),branches:[],
      consequent:block([...tail("left",ident("whenYes")), {kind:"return",values:[literal(1)]}])},
    ...tail("right",ident("whenNo")), {kind:"return",values:[literal(1)]},
  ])};
  // Replace the early return of the illustrative tail with one additional
  // effect, so each arm has one terminal exit and a three-statement suffix.
  const arm=source.body.statements[0];
  if(arm?.kind!=="if")throw Error("fixture");
  arm.consequent.statements[2]=emit(ident("left"));
  source.body.statements[3]=emit(ident("right"));
  const result=recoverCommonTerminalTails(source);
  expect(result.body.statements[0]).toEqual({kind:"local",names:["right"],values:[]});
  expect(result.body.statements[1]).toMatchObject({
    consequent:{statements:[{kind:"assign",targets:[ident("right")],values:[ident("whenYes")]}]},
    alternate:{statements:[{kind:"assign",targets:[ident("right")],values:[ident("whenNo")]}]},
  });
  expect(result.body.statements.slice(-3)).toEqual([emit(ident("right")),emit(ident("right")),{kind:"return",values:[literal(1)]}]);
});
