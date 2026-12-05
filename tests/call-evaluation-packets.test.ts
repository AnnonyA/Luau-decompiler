import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { block, chunk, ident, lit, type Expression, type Statement } from "../src/ast/Ast.js";
import { recoverCallEvaluationPackets } from "../src/ast/CallEvaluationPackets.js";
import { printLuau } from "../src/print/LuauPrinter.js";

const call = (name: string, ...args: Expression[]): Expression => ({
  kind: "call", callee: ident(name), args, open: false,
});
const declaration = (name: string, value: Expression, pc: number): Statement => ({
  kind: "local", names: [name], values: [value], definition: { prototypeId: 0, pc, register: pc },
});
const assignment = (name: string, value: Expression): Statement => ({
  kind: "assign", targets: [ident(name)], values: [value],
});
const consume = (...args: Expression[]): Statement => ({
  kind: "expression-stmt",
  expression: { kind: "call", callee: ident("savedCallee"), args, open: false,
    evaluation: { pc: 42, ownerProtoId: 0, operandPcs: [] } },
});
const setup = (): Statement[] => [
  declaration("savedCallee", { kind: "property", object: ident("receiver"), name: "call" }, 1),
  declaration("first", call("left"), 3),
  declaration("scratch", call("right"), 5),
  assignment("first", { kind: "binary", op: "==", left: ident("first"), right: ident("scratch") }),
  assignment("scratch", call("last")),
];
it("rejoins a call packet with reused registers and preserves the final scalar result", () => {
  const original = chunk([...setup(), consume(ident("first"), ident("scratch"))]);
  const recovered = recoverCallEvaluationPackets(original);
  expect(recovered.body.statements).toHaveLength(1);
  expect(printLuau(recovered)).toContain("(receiver.call)(left() == right(), (last()))");
  if (!process.env.LUVEX_NATIVE_LUAU) return;
  const prefix = `
local events = {}
local function left() table.insert(events, "left"); return 2 end
local function right() table.insert(events, "right"); return 2 end
local function last() table.insert(events, "last"); return nil, 92 end
local receiver = setmetatable({}, { __index = function(t,k)
  table.insert(events, k)
  return function(...) print(select("#", ...), ...) end
end });
`;
  const dir = mkdtempSync(join(tmpdir(), "luvex-call-packet-"));
  try {
    for (const ast of [original, recovered]) {
      const path = join(dir, "test.luau");
      writeFileSync(path, prefix + printLuau(ast) + '\nprint(table.concat(events, ","))\n');
      for (const profile of ["-O0", "-O1", "-O2"]) {
        expect(execFileSync(process.env.LUVEX_NATIVE_LUAU, [profile, path], { encoding: "utf8", timeout: 5000 }).trim())
          .toBe("2\ttrue\tnil\ncall,left,right,last");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("does not reorder potentially effectful calls when argument order is swapped", () => {
  const ast = chunk([...setup(), consume(ident("scratch"), ident("first"))]);
  expect(recoverCallEvaluationPackets(ast)).toBe(ast);
});

it("does not duplicate, discard, conditionally move or recapture an evaluation", () => {
  const cases = [
    [...setup(), consume(ident("first"), ident("first"), ident("scratch"))],
    [...setup(), consume(ident("first"))],
    [...setup(), consume({ kind: "binary", op: "and", left: lit(false), right: ident("first") }, ident("scratch"))],
    [...setup(), consume(ident("first"), ident("scratch")), { kind: "return", values: [ident("scratch")] } as Statement],
    [declaration("savedCallee", ident("output"), 1),
      declaration("result", { kind: "function-expr", params: [], isVararg: false,
        body: block([{ kind: "return", values: [ident("savedCallee")] }]) }, 2),
      consume(ident("result"))],
  ];
  for (const statements of cases) {
    const ast = chunk(statements);
    expect(recoverCallEvaluationPackets(ast)).toBe(ast);
  }
});

it("does not move a callee reload across an argument that mutates it", () => {
  const ast = chunk([
    declaration("first", call("replaceGlobalCallee"), 2),
    declaration("savedCallee", ident("globalCallee"), 3),
    consume(ident("first")),
  ]);
  // The captured lookup is after the argument's side effect, not before it.
  expect(recoverCallEvaluationPackets(ast)).toBe(ast);
});

it("treats a shared AST node as two distinct evaluation occurrences", () => {
  const next = call("nextValue");
  const ast = chunk([
    declaration("savedCallee", ident("output"), 1),
    declaration("first", next, 2),
    declaration("second", next, 3),
    consume(ident("second"), ident("first")),
  ]);
  expect(recoverCallEvaluationPackets(ast)).toBe(ast);
});

it("folds a private suffix without moving a barrier or changing the retained callee", () => {
  const barrier: Statement={kind:"expression-stmt",expression:call("barrier")};
  const original=chunk([
    declaration("savedCallee",ident("output"),1),
    declaration("prefix",lit(11),2),
    barrier,
    declaration("first",call("mark"),4),
    declaration("endValue",call("last"),5),
    consume(ident("prefix"),ident("first"),ident("endValue")),
  ]);
  const recovered=recoverCallEvaluationPackets(original);
  expect(recovered.body.statements).toHaveLength(4);
  expect(recovered.body.statements[2]).toBe(barrier);
  expect(printLuau(recovered)).toContain("savedCallee(prefix, mark(), (last()))");
  if(!process.env.LUVEX_NATIVE_LUAU)return;
  const setup=`
local events = {}
local function output(...) print(select("#", ...), ...) end
local function barrier() table.insert(events,"barrier") end
local function mark() table.insert(events,"mark"); return 17 end
local function last() table.insert(events,"last"); return nil, 19 end
`;
  const dir=mkdtempSync(join(tmpdir(),"luvex-packet-suffix-"));
  const file=join(dir,"source.luau");
  try{
    for(const ast of [original,recovered]){
      writeFileSync(file,setup+printLuau(ast)+'\nprint(table.concat(events, ","))\n');
      for(const opt of ["-O0","-O1","-O2"])
        expect(execFileSync(process.env.LUVEX_NATIVE_LUAU,[opt,file],{encoding:"utf8",timeout:5000})).toBe("3\t11\t17\tnil\nbarrier,mark,last\n");
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("does not move a captured prefix read before staged effects or reopen an unstaged pack",()=>{
  const make=():Statement[]=>[
    declaration("savedCallee",ident("output"),1),
    declaration("prefix",lit(11),2),
    declaration("mutate",{kind:"function-expr",params:[],isVararg:false,
      body:block([assignment("prefix",lit(19)),{kind:"return",values:[lit(17)]}])},3),
    declaration("first",call("mutate"),4),
    declaration("endValue",call("last"),5),
    consume(ident("prefix"),ident("first"),ident("endValue")),
  ];
  const closed=chunk(make());
  expect(recoverCallEvaluationPackets(closed)).toBe(closed);
  const parts=make(), last=parts.at(-1);
  if(last?.kind==="expression-stmt"&&last.expression.kind==="call")last.expression.open=true;
  const open=chunk(parts);
  expect(recoverCallEvaluationPackets(open)).toBe(open);
});

it("compares raw local definitions with the raw origin of the normalized call",async()=>{
  const {abc,decode,Opcode,proto}=await import("./helpers.ts");
  const {module}=decode(proto({instructions:[abc(Opcode.CALL,0,3,1),abc(Opcode.RETURN,0,1)]}));
  const call=module.prototypes[0]!.instructions[0]!;
  call.pc=42;
  call.originalPc=111;
  const original=chunk([
    declaration("savedCallee",ident("output"),102),
    declaration("first",callValue(),104),
    declaration("endValue",callValue(),106),
    consume(ident("first"),ident("endValue")),
  ]);
  function callValue():Expression { return {kind:"call",callee:ident("get"),args:[],open:false}; }
  expect(recoverCallEvaluationPackets(original)).toBe(original);
  expect(recoverCallEvaluationPackets(original,module).body.statements).toHaveLength(1);
  call.originalPc=103;
  expect(recoverCallEvaluationPackets(original,module)).toBe(original);
});

const concat = (left: Expression, right: Expression): Expression => ({ kind: "binary", op: "..", left, right });

it("inlines staged concatenation without merging native concat groups or moving a throw", () => {
  const make = (rightGroup: boolean) => chunk([
    declaration("savedCallee", ident("output"), 1),
    ...(rightGroup ? [declaration("initial", call("mark", lit("A")), 2)] : []),
    declaration("inner", concat(call("mark", lit("B")), call("mark", lit("C"))), 3),
    declaration("text", rightGroup ? concat(ident("initial"), ident("inner"))
      : concat(ident("inner"), call("mark", lit("A"))), 4),
    consume(ident("text")),
  ]);
  const left = make(false), right = make(true);
  const leftRecovered = recoverCallEvaluationPackets(left), rightRecovered = recoverCallEvaluationPackets(right);
  expect(leftRecovered.body.statements).toHaveLength(1);
  expect(rightRecovered.body.statements).toHaveLength(1);
  expect(printLuau(leftRecovered)).toContain('(mark("B") .. mark("C")) .. mark("A")');
  expect(printLuau(rightRecovered)).toContain('mark("A") .. (mark("B") .. mark("C"))');

  if (!process.env.LUVEX_NATIVE_LUAU) return;
  const prefix = `
local log = {}
local thrown = {}
local fail = false
local mt = {}
mt.__concat = function(a, b)
  table.insert(log, a.text .. "+" .. b.text)
  if fail then error(thrown) end
  return setmetatable({text = a.text .. b.text}, mt)
end
local function mark(text)
  table.insert(log, text)
  return setmetatable({text = text}, mt), "unused"
end
local function output(text) table.insert(log, "out:" .. text.text) end
local function run()
`;
  const suffix = `
end
local ok = pcall(run)
print(ok, table.concat(log, ","))
log = {}
fail = true
local _, err = pcall(run)
print(err == thrown, table.concat(log, ","))
`;
  const dir = mkdtempSync(join(tmpdir(), "luvex-concat-packet-"));
  try {
    const file = join(dir, "test.luau");
    for (const [ast, trace] of [
      [left, "true\tB,C,B+C,A,BC+A,out:BCA\ntrue\tB,C,B+C\n"],
      [leftRecovered, "true\tB,C,B+C,A,BC+A,out:BCA\ntrue\tB,C,B+C\n"],
      [right, "true\tA,B,C,B+C,A+BC,out:ABC\ntrue\tA,B,C,B+C\n"],
      [rightRecovered, "true\tA,B,C,B+C,A+BC,out:ABC\ntrue\tA,B,C,B+C\n"],
    ] as const) {
      writeFileSync(file, prefix + printLuau(ast) + suffix);
      for (const opt of ["-O0", "-O1", "-O2"])
        expect(execFileSync(process.env.LUVEX_NATIVE_LUAU, [opt, file], {encoding: "utf8", timeout: 5000})).toBe(trace);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it("does not inline a staged concat ahead of a previously completed left operand", () => {
  const ast = chunk([
    declaration("savedCallee", ident("output"), 1),
    declaration("inner", concat(call("mark", lit("B")), call("mark", lit("C"))), 2),
    declaration("initial", call("mark", lit("A")), 3),
    consume(concat(ident("initial"), ident("inner"))),
  ]);
  expect(recoverCallEvaluationPackets(ast)).toBe(ast);
});

it("folds native NAMECALL only for a stable receiver and leaves lookup after its arguments", async () => {
  const {abc, decode, Opcode, proto, strings} = await import("./helpers.ts");
  const {module} = decode(proto({
    maxStackSize: 12, constants: strings("method"),
    instructions: [
      abc(Opcode.NAMECALL, 5, 8), 0, abc(Opcode.CALL, 5, 3, 2),
      abc(Opcode.CALL, 0, 3, 1), abc(Opcode.RETURN, 0, 1),
    ],
  }));
  const code = module.prototypes[0]!.instructions;
  const lookup = code[0]!, invocation = code[1]!, consumer = code[2]!;
  lookup.pc = 8;
  invocation.pc = 10;
  consumer.pc = 42;
  const receiver = declaration("receiver", call("makeReceiver"), 1);
  const callee = declaration("savedCallee", ident("output"), 2);
  const method: Expression = {
    kind: "method-call", object: ident("receiver"), name: "method", args: [call("getArgument")], open: false,
    evaluation: {ownerProtoId: 0, pc: 10, operandPcs: []},
  };
  const methodResult = declaration("methodResult", method, 10);
  const last = declaration("tail", call("getTail"), 15);
  const consumption = consume(ident("methodResult"), ident("tail"));
  const original = chunk([receiver, callee, methodResult, last, consumption]);
  const recovered = recoverCallEvaluationPackets(original, module);
  expect(printLuau(recovered)).toContain("(output)(receiver:method(getArgument()), (getTail()))");
  expect(recovered.body.statements).toHaveLength(2);
  expect(recoverCallEvaluationPackets(original)).toBe(original);

  const write: Statement = assignment("receiver", call("otherReceiver"));
  const overwritten = chunk([receiver, callee, methodResult, last, consumption, write]);
  expect(recoverCallEvaluationPackets(overwritten, module)).toBe(overwritten);
  const mutate = declaration("mutate", {kind: "function-expr", params: [], isVararg: false, body: block([write])}, 3);
  const captured = chunk([receiver, callee, mutate, methodResult, last, consumption]);
  expect(recoverCallEvaluationPackets(captured, module)).toBe(captured);
  const open = chunk([receiver, callee, declaration("methodResult", {...method, open: true}, 10), last, consumption]);
  expect(recoverCallEvaluationPackets(open, module)).toBe(open);

  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const prefix = `
local events = {}
local poison = false
local function getArgument()
  table.insert(events, "arg")
  poison = true
  return 10
end
local function getTail()
  table.insert(events, "tail")
  return nil, "extra", nil
end
local function makeReceiver()
  table.insert(events, "receiver")
  return setmetatable({}, {__index = function(self, k)
    table.insert(events, "lookup:" .. k .. ":" .. tostring(poison))
    return function(actual, value)
      assert(actual == self)
      table.insert(events, "invoke:" .. tostring(value))
      return value + 1, "unused"
    end
  end})
end
local function output(...) table.insert(events, tostring(select("#", ...)) .. ":" .. tostring((...))) end
`;
  const dir = mkdtempSync(join(tmpdir(), "luvex-namecall-packet-"));
  try {
    const file = join(dir, "source.luau");
    for (const ast of [original, recovered]) {
      writeFileSync(file, prefix + printLuau(ast) + '\nprint(table.concat(events, ","))\n');
      for (const opt of ["-O0", "-O1", "-O2"])
        expect(execFileSync(vm, [opt, file], {encoding: "utf8", timeout: 7000})).toBe(
          "receiver,arg,lookup:method:true,invoke:10,tail,2:11\n");
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it("inlines one scratch lifetime and preserves its later independent reset", () => {
  const statements = [...setup(), consume(ident("first"), ident("scratch"))];
  const returnScratch: Statement = {kind: "return", values: [ident("scratch")]};
  const reset = assignment("scratch", call("later"));
  const original = chunk([...statements, reset, returnScratch]);
  const recovered = recoverCallEvaluationPackets(original);
  expect(recovered.body.statements).toHaveLength(3);
  expect(printLuau(recovered)).toContain("local scratch = later()\nreturn scratch");
  expect(recovered.body.statements[2]).toBe(returnScratch);

  const readBefore: Statement = {kind: "expression-stmt", expression: call("observe", ident("scratch"))};
  const earlierRead = chunk([...statements, readBefore, reset, returnScratch]);
  expect(recoverCallEvaluationPackets(earlierRead)).toBe(earlierRead);
  const self = chunk([...statements, assignment("scratch", call("later", ident("scratch"))), returnScratch]);
  expect(recoverCallEvaluationPackets(self)).toBe(self);
  const maySkip: Statement = {kind: "if", test: ident("flag"), consequent: block([reset]), branches: []};
  const conditional = chunk([...statements, maySkip, returnScratch]);
  expect(recoverCallEvaluationPackets(conditional)).toBe(conditional);
});

it("restores reversed ordering syntax only with an exact operand and metamethod schedule", () => {
  for (const [original, restored, metamethod] of [["<", ">", "lt"], ["<=", ">=", "le"]] as const) {
    const comparison: Expression = {
      kind: "binary", op: original, left: call("operand", lit("R")), right: ident("left"),
      nativeReadOrder: true,
    };
    const ast = chunk([
      declaration("savedCallee", ident("output"), 1),
      declaration("left", call("operand", lit("L")), 3),
      declaration("result", comparison, 5),
      consume(ident("result"), {kind: "paren", expression: call("after")}),
    ]);
    const recovered = recoverCallEvaluationPackets(ast);
    expect(recovered.body.statements).toHaveLength(1);
    expect(printLuau(recovered)).toContain(`operand("L") ${restored} operand("R")`);

    const other: Expression = {...comparison, op: "=="};
    const notOrdered = chunk([
      declaration("savedCallee", ident("output"), 1),
      declaration("left", call("operand", lit("L")), 3),
      declaration("result", other, 5),
      consume(ident("result"), {kind: "paren", expression: call("after")}),
    ]);
    expect(recoverCallEvaluationPackets(notOrdered)).toBe(notOrdered);

    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const prefix = `
local events = {}
local rejected = {}
local throw = false
local mt = {
  __lt = function(a,b)
    table.insert(events,"lt:" .. a.id .. b.id)
    if throw then error(rejected) end
    return true
  end,
  __le = function(a,b)
    table.insert(events,"le:" .. a.id .. b.id)
    if throw then error(rejected) end
    return true
  end,
}
local function operand(id)
  table.insert(events,id)
  return setmetatable({id = id},mt), "discarded"
end
local function after()
  table.insert(events,"after")
  return nil, "extra", nil
end
local function output(...)
  table.insert(events, tostring(select("#",...)) .. ":" .. tostring((...)))
end
local function run()
`;
    const suffix = `
end
run()
print(table.concat(events,","))
throw = true; events = {}
local ok, err = pcall(run)
print(ok, err == rejected, table.concat(events,","))
`;
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-order-packet-"));
    try {
      const file = join(dir, "case.luau");
      for (const node of [ast, recovered]) {
        writeFileSync(file, prefix + printLuau(node) + suffix);
        for (const opt of ["-O0", "-O1", "-O2"])
          expect(execFileSync(vm, [opt, file], {encoding: "utf8", timeout: 7000})).toBe(
            `L,R,${metamethod}:RL,after,2:true\nfalse\ttrue\tL,R,${metamethod}:RL\n`);
      }
    } finally { rmSync(dir, {recursive: true, force: true}); }
  }
});

it("does not rewrite an open tail which reads a temporary consumed in the prefix", async () => {
  const {abc, decode, Opcode, proto} = await import("./helpers.ts");
  const {module} = decode(proto({
    maxStackSize: 12,
    instructions: [abc(Opcode.CALL, 2, 2, 0), abc(Opcode.CALL, 0, 0, 1), abc(Opcode.RETURN, 0, 1)],
  }));
  module.prototypes[0]!.instructions[0]!.pc = 41;
  module.prototypes[0]!.instructions[1]!.pc = 42;
  const tail = {
    kind: "call", callee: ident("tail"), args: [ident("scratch")], open: false,
    evaluation: {ownerProtoId: 0, pc: 41, operandPcs: []},
  } satisfies Expression;
  const use = consume(ident("first"), tail);
  if (use.kind !== "expression-stmt" || use.expression.kind !== "call") throw Error("invalid setup");
  use.expression.open = true;
  const ast = chunk([
    declaration("savedCallee", ident("output"), 1),
    declaration("first", call("prefix"), 2),
    declaration("scratch", call("previous"), 3),
    use,
  ]);
  expect(recoverCallEvaluationPackets(ast, module, module)).toBe(ast);
});
