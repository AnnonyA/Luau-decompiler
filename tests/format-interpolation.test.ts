import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {block, chunk, ident, lit, type Expression, type FunctionDeclaration} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {decompile} from "../src/decompile.ts";

const method = (format: string, args: Expression[]): Expression =>
  ({kind: "method-call", object: lit(format), name: "format", args, open: false});
const local = (value: Expression, names = ["value"]) => chunk([{kind: "local", names, values: [value]}]);

it("recovers a literal format's scalar protocol and exact percent/brace escapes", () => {
  expect(printLuau(local(method("100%% {%*} `%*", [lit(3), {kind: "unary", op: "not", argument: ident("flag")}]))))
    .toBe("local value = `100% \\{{3}} \\`{not flag}`\n");
});

it.each(["%s", "%d", "%q", "%", "%* %*", "%%*"])("retains the original method for unsupported protocol %s", format => {
  expect(printLuau(local(method(format, [lit(2)])))).toContain(":format(2)");
});

it("declines arguments that may be compiler-propagated string constants", () => {
  const candidates: Expression[] = [lit("value"), ident("value"), {kind: "call", callee: ident("value"), args: [], open: false},
    {kind: "binary", op: "..", left: lit("one"), right: lit("two")},
    {kind: "binary", op: "or", left: ident("value"), right: lit(1)},
    {kind: "if-expr", test: ident("flag"), consequent: lit(1), alternate: lit("value"), branches: []}];
  for (const value of candidates) expect(printLuau(local(method("%*", [value])))).toContain(":format(");
});

it("recovers scalar interpolation of method and variadic parameters", () => {
  const fn: FunctionDeclaration = {kind: "function-decl", local: false, name: "items:label",
    params: ["name"], isVararg: false, body: local(method("item %*", [ident("name")])).body};
  expect(printLuau(chunk([fn]))).toContain("local value = `item {name}`");
  expect(printLuau(chunk([{...fn, local: true, name: "label", isVararg: true}]))).toContain("`item {name}`");
  expect(printLuau(chunk([{...fn, local: true, name: "label"}]))).toContain(':format(name)');
});

it("keeps the format call when one reused argument node also reads a string initializer", () => {
  const arg = ident("name");
  const scalar = local(method("item %*", [arg])).body.statements;
  const ast = chunk([{kind: "function-decl", local: true, name: "show", params: ["name"], isVararg: true,
    body: block(scalar)}, {kind: "local", names: ["name"], values: [lit("constant")]}, ...scalar]);
  expect(printLuau(ast).match(/:format\(name\)/g)).toHaveLength(2);
});

it("retains open, fixed-wide, unused and table-tail results", () => {
  const format = method("%*", [lit(2)]);
  expect(printLuau(chunk([{kind: "return", values: [format]}]))).toContain(":format(2)");
  expect(printLuau(local(format, ["first", "second"]))).toContain(":format(2)");
  expect(printLuau(chunk([{kind: "expression-stmt", expression: format}]))).toContain(":format(2)");
  expect(printLuau(local({kind: "table", fields: [{value: format}]}))).toContain(":format(2)");
  expect(printLuau(local(method("%*", [{kind: "vararg"}])))).toContain(":format(...)");
});

it("omits a scalar interpolation return group without discarding a required receiver group", () => {
  const scalar: Expression = {kind: "paren", expression: method("%*", [lit(2)])};
  expect(printLuau(chunk([{kind: "return", values: [scalar]}]))).toBe("return `{2}`\n");
  expect(printLuau(local({kind: "index", table: scalar, key: lit(1)}))).toBe("local value = (`{2}`)[1]\n");
});

it("respects the interpolation option", () => {
  expect(printLuau(local(method("%*", [lit(2)])), {interpolatedStrings: false})).toBe('local value = ("%*"):format(2)\n');
});

it("groups an interpolated table instead of emitting forbidden double braces", () => {
  expect(printLuau(local(method("%*", [{kind: "table", fields: [{name: "marker", value: lit(11)}]}]))))
    .toBe("local value = `{({ marker = 11 })}`\n");
});

const fixture = (name: string) => readFileSync(new URL(`./fixtures/format-interpolation/${name}`, import.meta.url));
type Manifest = {
  source: string; sourceSha256: string; inputs: Array<{path: string; sha256: string; pin: string; profile: string}>;
};
for (const name of ["manifest.json", "review-manifest.json", "tostring-scalar-manifest.json"]) {
const manifest = JSON.parse(fixture(name).toString()) as Manifest;
for (const input of manifest.inputs) it(`validates ${manifest.source} at ${input.pin} ${input.profile}`, () => {
  expect(createHash("sha256").update(fixture(manifest.source)).digest("hex")).toBe(manifest.sourceSha256);
  const bytes = fixture(input.path);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(input.sha256);
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toContain("`");
  if (name === "manifest.json") expect(result.source).toContain(":format(");
  else if (name === "review-manifest.json") expect(result.source).toContain("{({ marker = 11 })}");
  else {
    expect(result.source).toContain("`fixed%:{tostring(");
    expect(result.source).toContain('`pair%:{tostring(');
    expect(result.source).toContain('"open%%:%*"):format(');
  }
});
}

it("recovers scalar interpolation of an opaque imported call result only before any reassignment", () => {
  const load:Expression={kind:"call",callee:ident("require"),args:[ident("modulePath")],open:false};
  const value:Expression={kind:"call",callee:ident("render"),args:[ident("input")],open:false};
  const importStatement={kind:"local" as const,names:["render"],values:[load]};
  const use=local(method("value %*",[ident("label")])).body.statements;
  const assignment={kind:"assign" as const,targets:[ident("render")],values:[ident("another")]};
  const shadow={kind:"local" as const,names:["require"],values:[ident("other")]};
  const build=(head:typeof importStatement[]|[])=>[...head,importStatement,...local(value,["label"]).body.statements,...use];
  expect(printLuau(chunk(build([])))).toContain("`value {label}`");
  expect(printLuau(chunk(build([shadow])))).toContain(":format(label)");
  expect(printLuau(chunk([importStatement,assignment,...build([]).slice(1)]))).toContain(":format(label)");
});

it("recovers a named member's runtime inputs without folding properties of static tables", () => {
  const table:Expression={kind:"table",fields:[{name:"Text",value:lit("constant")}]};
  const body=block([...local({kind:"property",object:ident("object"),name:"Text"},["label"]).body.statements,
    ...local(method("%* %*",[ident("label"),ident("key")])).body.statements]);
  const methodName:FunctionDeclaration={kind:"function-decl",local:false,name:"render.labels",
    params:["object","key"],isVararg:false,body};
  expect(printLuau(chunk([{kind:"local",names:["render"],values:[table]},methodName]))).toContain("`{label} {key}`");
  const plain={...methodName,local:true,name:"labels"};
  expect(printLuau(chunk([plain]))).toContain(":format(label, key)");
  const tableLabel=local({kind:"property",object:ident("object"),name:"Text"},["label"]).body.statements;
  expect(printLuau(chunk([...local(table,["object"]).body.statements,...tableLabel,
    ...local(method("%*",[ident("label")])).body.statements]))).toContain(":format(label)");
});

it("recovers a scalar adjusted tostring without accepting the open or shadowed call", () => {
  const call: Expression = {kind:"call", callee:ident("tostring"), args:[ident("input")], open:true};
  const scalar: Expression = {kind:"paren", expression:call};
  const format = method("value %*", [scalar]);
  expect(printLuau(local(format))).toContain('`value {tostring(input)}`');
  expect(printLuau(local(method("value %*", [call])))).toContain(":format(tostring(input))");
  expect(printLuau(local(method("value %* / %*", [call, scalar])))).toContain(
    '`value {tostring(input)} / {tostring(input)}`');
  const shadow = {kind:"local" as const,names:["tostring"],values:[ident("other")]};
  expect(printLuau(chunk([shadow, ...local(format).body.statements]))).toContain(":format((tostring(input)))");
  const write = {kind:"assign" as const,targets:[ident("tostring")],values:[ident("other")]};
  expect(printLuau(chunk([write, ...local(format).body.statements]))).toContain(":format((tostring(input)))");
});


it("recovers opaque property and adjusted method input without truncating open packs", () => {
  const property:Expression={kind:"property",object:ident("object"),name:"Text"};
  const call:Expression={kind:"method-call",object:ident("object"),name:"produce",args:[],open:false};
  const adjusted:Expression={kind:"paren",expression:call};
  const result=(args:Expression[])=>method("%* %*",args);
  const fn=(rhs:Expression):FunctionDeclaration=>({
    kind:"function-decl",name:"view",local:true,params:["object"],isVararg:true,
    body:block([{kind:"return",values:[{kind:"paren",expression:rhs}]}]),
  });
  expect(printLuau(chunk([fn(result([property,adjusted]))]))).toContain("return `{object.Text} {object:produce()}`");
  expect(printLuau(chunk([fn(result([property,call]))]))).toContain(":format(object.Text, object:produce())");
  const fixedTable:Expression={kind:"table",fields:[{name:"Text",value:lit("fixed")}]};
  expect(printLuau(chunk([...local(fixedTable,["object"]).body.statements,...local(result([property,adjusted])).body.statements])))
    .toContain(":format(object.Text, (object:produce()))");
});

const propertyReturns=JSON.parse(fixture("return-property-manifest.json").toString()) as {
  source: string; sourceSha256: string; profiles: { file: string; sha256: string }[];
};
for (const p of propertyReturns.profiles) it(`keeps native property format and pack boundaries for ${p.file}`,()=>{
  expect(createHash("sha256").update(fixture(propertyReturns.source)).digest("hex")).toBe(propertyReturns.sourceSha256);
  const bytes=fixture(p.file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(p.sha256);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toContain('return `property={object.Text} method={object:produce()}`');
  expect(result.source).toContain('return ("property=%* method=%*"):format(object.Text, object:produce())');
  expect(result.source).toMatch(/return \(\("value=%\*"\):format\((?:"foldable"|literal)\)\)/);
});

it("prints written lexical cells as runtime interpolation values, not constants",()=>{
  const binding=local(lit("constant"),["label"]).body.statements[0]!;
  const write={kind:"assign" as const,targets:[ident("label")],values:[lit("updated")]};
  const format=local(method("%*",[ident("label")]),["out"]).body.statements[0]!;
  const branch={kind:"if" as const,test:ident("flag"),consequent:block([write]),branches:[]};
  expect(printLuau(chunk([binding,branch,format]))).toContain("local out = `{label}`");
  expect(printLuau(chunk([binding,format]))).toContain(":format(label)");
});

it("adjusts arbitrary self calls only when the native format argument is already scalar",()=>{
  const call:Expression={kind:"method-call",name:"produce",object:ident("opaque"),args:[],open:false};
  const scalar:Expression={kind:"paren",expression:call};
  expect(printLuau(local(method("%*",[scalar])))).toContain("`{opaque:produce()}`");
  expect(printLuau(local(method("%* %*",[call,lit(3)])))).toContain("`{opaque:produce()} {3}`");
  expect(printLuau(local(method("%*",[call])))).toContain(":format(opaque:produce())");
});
