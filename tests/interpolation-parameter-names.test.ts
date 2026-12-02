import {expect,it} from "vitest";
import {block,chunk,ident,type Expression} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverInterpolationParameterNames} from "../src/reconstruct/InterpolationParameterNames.ts";

const bin=(op:"+"|"-"|"*",left:Expression,right:Expression):Expression=>({kind:"binary",op,left,right});
const raw=bin("+",bin("*",bin("-",ident("b"),ident("a")),ident("c")),ident("a"));
const make=(swapped=false,method=true)=>chunk([{
  kind:"function-decl",local:true,name:"lerpSample",params:["a","b","c"],isVararg:false,body:block([
    {kind:"if",test:ident("scalar"),consequent:block([{kind:"return",values:[raw]}]),branches:[]},
    ...(method?[{kind:"return" as const,values:[{
      kind:"method-call" as const,object:ident(swapped?"b":"a"),name:"Lerp",args:[ident(swapped?"a":"b"),ident("c")],open:false,
    }]}]:[]),
  ]),
}]);
it("names endpoints and ratio only when scalar and method dispatch agree",()=>{
  const result=printLuau(recoverInterpolationParameterNames(make(),new Set()));
  expect(result).toContain("lerpSample(from, to, ratio)");
  expect(result).toContain("(to - from) * ratio + from");
  expect(result).toContain("from:Lerp(to, ratio)");
});
it("preserves ambiguous or documented parameters",()=>{
  for(const ast of [make(true),make(false,false)])expect(recoverInterpolationParameterNames(ast,new Set())).toBe(ast);
  const native=make();
  expect(recoverInterpolationParameterNames(native,new Set(["a"]))).toBe(native);
});
