import {expect,it} from "vitest";
import {block,ident,lit,type Expression,type IfStatement,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";

const probe = (tag: string): Expression => ({kind:"call",callee:ident("probe"),args:[lit(tag)],open:false});
const work = (tag: string): Statement => ({kind:"return",values:[lit(tag),lit(null)]});
const inner: IfStatement = {
  kind:"if",test:probe("inner"),consequent:block([work("yes")]),
  branches:[{test:probe("third"),body:block([work("third")])}],alternate:block([work("no")]),
};
const outer = (fallback: Statement[]): IfStatement => ({
  kind:"if",test:probe("outer"),consequent:block([work("outer")]),
  branches:[],alternate:block(fallback),
});

it("prints a late sole alternate conditional as a single ordered ladder",()=>{
  expect(printLuau({kind:"chunk",body:block([outer([inner])])})).toBe(
    'if probe("outer") then\n    return "outer", nil\n'+
    'elseif probe("inner") then\n    return "yes", nil\n'+
    'elseif probe("third") then\n    return "third", nil\n'+
    'else\n    return "no", nil\nend\n',
  );
});

it("does not absorb a scope declaration or any trailing work",()=>{
  const local:Statement={kind:"local",names:["scope"],values:[probe("local")]};
  expect(printLuau({kind:"chunk",body:block([outer([local,inner])])}))
    .toContain('else\n    local scope = probe("local")\n    if probe("inner") then');
  const trailing:Statement={kind:"expression-stmt",expression:probe("trailing")};
  expect(printLuau({kind:"chunk",body:block([outer([inner,trailing])])}))
    .toContain('else\n    if probe("inner") then');
});
