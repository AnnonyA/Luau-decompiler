import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {recoverRestoredValueChains} from "../src/reconstruct/RestoredValueChains.js";
import {printLuau} from "../src/print/LuauPrinter.js";
const tap=(pc:number,...args:Expression[]):Expression=>({kind:"call",callee:ident("appendReturn"),args,open:false,
  nativeRestoredAppend:{prototypeId:0,writePc:pc,copyPc:pc+1}});
const choose=(nonRoot:boolean)=>{
  const call=tap(3,lit("branch"),ident("candidate"));
  const right:Expression=nonRoot?{kind:"unary",op:"not",argument:call}:call;
  const append:Statement={kind:"assign",targets:[ident("held")],values:[right]};
  return chunk([
    {kind:"local",names:["held"],values:[tap(1,lit("root"),ident("candidate"))]},
    {kind:"if",test:ident("held"),consequent:block([append]),branches:[]},
    {kind:"local",names:["out"],values:[{kind:"binary",op:"or",left:{kind:"unary",op:"not",argument:ident("held")},
      right:{kind:"call",callee:ident("collectAndObserve"),args:[],open:false}}]},
    {kind:"return",values:[ident("out")]},
  ]);
};
it("leaves the private local live during the next effect when it may hold an object",()=>{
  expect(printLuau(recoverRestoredValueChains(choose(false)))).toBe(
    'local held = appendReturn("root", candidate) and appendReturn("branch", candidate)\n'+
    'local out = not held or collectAndObserve()\nreturn out\n');
  expect(printLuau(recoverRestoredValueChains(choose(true)))).toBe(
    'local out = not (appendReturn("root", candidate) and not appendReturn("branch", candidate)) or collectAndObserve()\nreturn out\n');
});
