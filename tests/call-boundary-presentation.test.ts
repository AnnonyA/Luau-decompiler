import { expect, it } from "vitest";
import { block, chunk, ident, lit, type Expression, type Statement } from "../src/ast/Ast.js";
import { groupedCallBoundaries } from "../src/print/CallBoundaries.js";
import { printLuau } from "../src/print/LuauPrinter.js";

const invoke = (callee: Expression): Extract<Expression, {kind: "call"}> =>
  ({kind: "call", callee, args: [], open: false, preserveBoundary: true});
const fn = (isVararg = false): Expression =>
  ({kind: "function-expr", params: [], isVararg, body: block([{kind: "return", values: [ident("token")]}])});
const local = (name: string, value: Expression): Statement => ({kind: "local", names: [name], values: [value]});
const output = (prefix: Statement[], call: Expression) => printLuau(chunk([...prefix, {kind: "return", values: [call]}]));

it("keeps possible builtin calls grouped and permits fields of a returned object", () => {
  expect(output([], invoke({kind: "property", object: ident("math"), name: "floor"})))
    .toBe("return (math.floor)()\n");
  expect(output([local("service", {kind: "call", callee: ident("resolve"), args: [], open: false})],
    invoke({kind: "property", object: ident("service"), name: "fetch"})))
    .toContain("return service.fetch()\n");
});

it("prints calls through replaced globals and their library fields directly", () => {
  const replace = (name: string): Statement => ({kind: "assign", targets: [ident(name)], values: [ident("replacement")]});
  expect(output([replace("require")], invoke(ident("require")))).toContain("return (require)()\n");
  expect(output([replace("type")], invoke(ident("type")))).toContain("return type()\n");
  const floor = invoke({kind: "property", object: ident("math"), name: "floor"});
  expect(output([replace("math")], floor)).toContain("return math.floor()\n");
  expect(output([replace("type"), local("alias", ident("type"))], invoke(ident("alias"))))
    .toContain("return alias()\n");
});

it("distinguishes replacing a global from writing a field or a shadowing local", () => {
  const floor: Expression = {kind: "property", object: ident("math"), name: "floor"};
  const fieldWrite: Statement = {kind: "assign", targets: [floor], values: [fn()]};
  const shadow: Statement = {kind: "do", body: block([local("math", lit(null)),
    {kind: "assign", targets: [ident("math")], values: [lit(1)]}])};
  expect(output([fieldWrite, shadow], invoke(floor))).toContain("return (math.floor)()\n");
});

it("retains the strong boundary through immutable literal aliases", () => {
  expect(output([local("original", fn()), local("alias", ident("original"))], invoke(ident("alias"))))
    .toContain("return (true and alias)()\n");
});

it("retains the strong boundary for a function in a local table initializer", () => {
  expect(output([local("methods", {kind: "table", fields: [{name: "run", value: fn()}]})],
    invoke({kind: "property", object: ident("methods"), name: "run"})))
    .toContain("return (true and methods.run)()\n");
});

it("prints a later-installed table method directly and keeps computed constructor keys conservative", () => {
  const run: Expression = {kind: "property", object: ident("methods"), name: "run"};
  const setup: Statement[] = [local("methods", {kind: "table", fields: [{name: "other", value: fn()}]}),
    {kind: "assign", targets: [run], values: [ident("handler")]}];
  expect(output(setup, invoke(run))).toContain("return methods.run()\n");
  expect(output([local("methods", {kind: "table", fields: [{key: ident("key"), value: fn()}]})], invoke(run)))
    .toContain("return (true and methods.run)()\n");
  expect(output([local("methods", {kind: "table", fields: [{name: "run", value: invoke(ident("factory"))}]})],
    invoke(run))).toContain("return methods.run()\n");
});

it("keeps a direct local call when a global environment access disables inlining for the chunk", () => {
  for (const name of ["getfenv", "setfenv"]) {
    const target = local("handler", fn());
    expect(output([local("reflect", ident(name)), target], invoke(ident("handler")))).toContain("return handler()\n");
    expect(output([local(name, ident("replacement")), local("reflect", ident(name)), target], invoke(ident("handler"))))
      .toContain("return (true and handler)()\n");
  }
});

it("uses runtime fields of variadic parameters and iterator variables", () => {
  const run = invoke({kind: "property", object: ident("item"), name: "run"});
  const body = block([{kind: "return", values: [run]}]);
  const wrapper: Statement = {kind: "function-decl", local: true, name: "apply", params: ["item"], isVararg: true, body};
  expect(printLuau(chunk([wrapper]))).toContain("return item.run()");
  expect(printLuau(chunk([{...wrapper, isVararg: false}]))).toContain("return (item.run)()");
  expect(printLuau(chunk([{...wrapper, local: false, name: "module:apply", isVararg: false}])))
    .toContain("return item.run()");
  expect(printLuau(chunk([{kind: "generic-for", names: ["key", "item"], iterators: [ident("records")], body}])))
    .toContain("return item.run()");
});

it("distinguishes a direct library alias from a field on a second local alias", () => {
  const floor = (name: string) => invoke({kind: "property", object: ident(name), name: "floor"});
  const library = local("library", ident("math"));
  expect(output([library], floor("library"))).toContain("return (library.floor)()");
  expect(output([library, local("alias", ident("library"))], floor("alias"))).toContain("return alias.floor()");
});

it("resolves a parameter independently of a same-named outer literal", () => {
  const call = invoke(ident("handler"));
  const ast = chunk([local("handler", fn()), {kind: "function-decl", name: "apply", local: true,
    params: ["handler"], isVararg: false, body: block([{kind: "return", values: [call]}])}]);
  expect(groupedCallBoundaries(ast.body).has(call)).toBe(true);
  expect(printLuau(ast)).toContain("return (handler)()\n");
});

it("keeps a captured immutable literal protected in a nested function", () => {
  const call = invoke(ident("handler"));
  const ast = chunk([local("handler", fn()), {kind: "function-decl", name: "apply", local: true,
    params: [], isVararg: false, body: block([{kind: "return", values: [call]}])}]);
  expect(groupedCallBoundaries(ast.body).has(call)).toBe(false);
  expect(printLuau(ast)).toContain("return (true and handler)()\n");
});

it("permits a written target and a known non-inlineable variadic literal", () => {
  expect(output([local("handler", fn()), {kind: "assign", targets: [ident("handler")], values: [ident("replacement")]}],
    invoke(ident("handler")))).toContain("return handler()\n");
  expect(output([local("handler", fn(true))], invoke(ident("handler"))))
    .toContain("return handler()\n");
});

it("does not create another adjustment around an already grouped callee", () => {
  expect(output([], invoke({kind: "paren", expression: ident("external")})))
    .toBe("return (external)()\n");
});

it("prints scalar constant-string table keys in record form", () => {
  const table: Expression = {kind: "table", fields: [
    {key: lit("code"), value: lit(5)}, {key: lit("two words"), value: lit(6)},
    {key: lit("end"), value: lit(7)}, {key: ident("dynamic"), value: lit(8)},
  ]};
  expect(output([], table)).toBe('return { code = 5, ["two words"] = 6, ["end"] = 7, [dynamic] = 8 }\n');
});

it.each([undefined, "other", "run"])("preserves a table function's recorded debug name %s", debugName => {
  const value: Expression = {...fn(), debugName} as Extract<Expression, {kind: "function-expr"}>;
  const table: Expression = {kind: "table", fields: [{key: lit("run"), value}]};
  expect(output([], table)).toContain(debugName === "run" ? "run = function" : '["run"] = function');
});

it("prints receiver fields ungrouped only for an uncalled direct module export",()=>{
  const use=invoke({kind:"property",object:ident("renderer"),name:"draw"});
  const exportReturn:Statement={kind:"return",values:[ident("create")]};
  const factory:Statement={kind:"function-decl",local:true,name:"create",params:["renderer"],isVararg:false,
    body:block([{kind:"return",values:[{kind:"function-expr",params:[],isVararg:false,
      body:block([{kind:"return",values:[use]}])}]}])};
  expect(printLuau(chunk([factory,exportReturn]))).toContain("return renderer.draw()");
  const internal:Statement={kind:"expression-stmt",expression:{kind:"call",callee:ident("create"),
    args:[{kind:"table",fields:[{name:"draw",value:fn()}]}],open:false}};
  expect(printLuau(chunk([factory,internal,exportReturn]))).toContain("return (renderer.draw)()");
  expect(printLuau(chunk([factory,{kind:"return",values:[{kind:"table",fields:[{name:"factory",value:ident("create")}]}]}])))
    .toContain("return (renderer.draw)()");
});

it("does not use a returned function expression as proof when its node is shared with a local call",()=>{
  const use=invoke({kind:"property",object:ident("renderer"),name:"draw"});
  const literal:Expression={kind:"function-expr",params:["renderer"],isVararg:false,
    body:block([{kind:"return",values:[use]}])};
  expect(printLuau(chunk([{kind:"return",values:[literal]}]))).toContain("return renderer.draw()");
  const internal:Statement={kind:"expression-stmt",expression:{kind:"call",callee:ident("private"),
    args:[{kind:"table",fields:[{name:"draw",value:fn()}]}],open:false}};
  expect(printLuau(chunk([local("private",literal),internal,{kind:"return",values:[literal]}])))
    .toContain("return (true and renderer.draw)()");
});

it("knows only literal fields of a directly returned table are opaque to local inlining",()=>{
  const use=invoke({kind:"property",object:ident("provider"),name:"start"});
  const field:Expression={kind:"function-expr",params:["provider"],isVararg:false,
    body:block([{kind:"return",values:[use]}])};
  const m=local("module",{kind:"table",fields:[{name:"run",value:field}]});
  const internal:Statement={kind:"expression-stmt",expression:{
    kind:"call",callee:{kind:"property",object:ident("module"),name:"run"},args:[ident("math")],open:false}};
  const exported:Statement={kind:"return",values:[ident("module")]};
  expect(printLuau(chunk([m,internal,exported]))).toContain("return provider.start()");
  const privateReturn:Statement={kind:"return",values:[lit(0)]};
  expect(printLuau(chunk([m,internal,privateReturn]))).toContain("return (provider.start)()");
  const alias=local("alias",ident("module"));
  expect(printLuau(chunk([m,internal,alias,{kind:"return",values:[ident("alias")]}])))
    .toContain("return (provider.start)()");
  expect(printLuau(chunk([m,internal,local("reused",field),exported])))
    .toContain("return (true and provider.start)()");
});
