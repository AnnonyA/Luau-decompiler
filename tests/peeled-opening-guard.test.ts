import {readFileSync} from "node:fs";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {linkNumericStepEntries, normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {BuiltinFunction} from "../src/decode/Opcode.ts";
import {abc,ad,decode,importConst,Opcode,proto,strings} from "./helpers.ts";

it.each(["same","different taken","different predicate","different fallback","poll"] as const)(
  "retains both ordered exits of a copied opening guard (%s)",variant=>{
    const packet=(second:boolean)=>[
      abc(Opcode.LOADB,6,1),abc(Opcode.FASTCALL2K,BuiltinFunction.RAWEQUAL,3,5),0,
      abc(Opcode.MOVE,5,second&&variant==="different fallback"?2:3),ad(Opcode.LOADK,6,0),
      ad(Opcode.GETIMPORT,4,2),0x40100000,abc(Opcode.CALL,4,3,2),
    ];
    const {module}=decode(proto({maxStackSize:7,constants:[{kind:"number",value:1},...strings("rawequal"),importConst(["rawequal"])],instructions:[
      ad(Opcode.LOADN,0,0),ad(Opcode.LOADN,1,3),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),ad(Opcode.FORNPREP,1,23),
      ...packet(false),ad(Opcode.JUMPIFNOT,4,1),ad(Opcode.JUMP,0,1),abc(Opcode.ADDK,0,0,0),ad(Opcode.FORNLOOP,1,1),ad(Opcode.JUMP,0,10),
      ...packet(true),ad(variant==="different predicate"?Opcode.JUMPIF:Opcode.JUMPIFNOT,4,variant==="different taken"?-11:-12),
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,-12),abc(Opcode.RETURN,0,2),
    ]}));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.FASTCALL2K)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
it.each(["same","different table"] as const)("keeps copied indexed reads exact (%s)",variant=>{
  const {module}=decode(proto({maxStackSize:7,numParams:1,instructions:[
    ad(Opcode.LOADN,6,0),ad(Opcode.LOADN,1,3),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),ad(Opcode.FORNPREP,1,6),
    abc(Opcode.GETTABLE,4,0,3),abc(Opcode.ADD,6,6,4),ad(Opcode.FORNLOOP,1,1),ad(Opcode.JUMP,0,2),
    abc(Opcode.GETTABLE,4,variant==="different table"?5:0,3),ad(Opcode.JUMP,0,-5),abc(Opcode.RETURN,6,2),
  ]}));
  const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
  expect(cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions).filter(i=>i.opcode===Opcode.GETTABLE))
    .toHaveLength(variant==="same"?1:2);
});

it.each(["same", "different value", "different allocation AUX", "same negation", "different negation operand",
  "same multiply", "different multiply operand"] as const)(
  "only shares a byte-identical new table entry packet (%s)", variant => {
    const packet = (second: boolean) => [
      abc(Opcode.NEWTABLE, 4), second && variant === "different allocation AUX" ? 2 : 1,
      variant.endsWith("negation") || variant === "different negation operand"
        ? abc(Opcode.MINUS, 5, second && variant.startsWith("different") ? 2 : 3)
        : variant.endsWith("multiply") || variant === "different multiply operand"
          ? abc(Opcode.MUL, 5, 3, second && variant.startsWith("different") ? 2 : 3)
          : second && variant === "different value" ? ad(Opcode.LOADN, 5, 99) : abc(Opcode.MOVE, 5, 3),
    ];
    const {module} = decode(proto({maxStackSize: 6, instructions: [
      abc(Opcode.NEWTABLE, 0), 2,
      ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
      ad(Opcode.FORNPREP, 1, 12), ...packet(false),
      abc(Opcode.SETLIST, 4, 5, 2), 1, abc(Opcode.SETTABLE, 4, 0, 3),
      ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 4), ...packet(true),
      ad(Opcode.JUMP, 0, -9), abc(Opcode.RETURN, 0, 2),
    ]}));
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    expect(cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions)
      .filter(i => i.opcode === Opcode.NEWTABLE && i.a === 4)).toHaveLength(variant.startsWith("same") ? 1 : 2);
  },
);

it.each([["peeled-move-guard", 1], ["peeled-move-guard-reversed", 2]] as const)(
  "matches a MOVE prelude only when the guarded destinations stay ordered (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-move-guard/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.MOVE && i.a === 4 && i.b === 3)).toHaveLength(count);
  },
);

it.each([["peeled-close-packet", 1], ["different-close-threshold", 2]] as const)(
  "only combines matching per-trip REF close thresholds (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-close-packet/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(count);
  },
);

it.each([["peeled-inner-test", 1], ["observed-inner-test-bound", 2]] as const)(
  "only restores a peeled inner test without an observable scratch write (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-inner-test/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.LOADK && i.a === 4)).toHaveLength(count);
    expect(live.filter(i => i.opcode === Opcode.JUMPBACK)).toHaveLength(1);
  },
);

it.each([["peeled-upvalue-prelude", 1], ["different-upvalue-store-key", 2]] as const)(
  "keeps different named stores after the captured method call (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-upvalue-prelude/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const output = normalizeControlFlow(module);
    const worker = output.prototypes[output.prototypes[module.mainProtoId]!.childProtoIds[1]!]!;
    const cfg = buildControlFlowGraph(worker);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NAMECALL)).toHaveLength(count);
    expect(new Set(live.filter(i => i.opcode === Opcode.SETTABLEKS).map(i => i.aux)).size).toBe(count);
  },
);

it.each([["peeled-fixed-fastcall", 1], ["different-fastcall-guard-operand", 2]] as const)(
  "keeps comparison operands after a copied fixed fastcall exact (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-fixed-fastcall/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.FASTCALL1)).toHaveLength(count);
    expect(new Set(live.filter(i => i.opcode === Opcode.JUMPIFNOTEQ).map(i => i.aux)).size).toBe(count);
  },
);

it.each([["peeled-subtraction", 1], ["peeled-subtraction-immediate", 1],
  ["different-subtraction-operand", 2]] as const)(
  "keeps exact subtraction before closing a per-iteration REF cell (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-subtraction/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.SUB || i.opcode === Opcode.SUBK)).toHaveLength(count);
  },
);

it.each([["peeled-table-prefix", 1], ["different-table-prefix-test", 2]] as const)(
  "keeps a distinct numeric test after open varargs and a fresh table (%s)", (id, count) => {
    const bytes = readFileSync(new URL(`./fixtures/peeled-table-prefix/${id}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const output = normalizeControlFlow(module);
    const worker = output.prototypes[output.prototypes[module.mainProtoId]!.childProtoIds[0]!]!;
    const cfg = buildControlFlowGraph(worker);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWTABLE)).toHaveLength(count);
    expect(live.filter(i => i.opcode === Opcode.GETVARARGS && i.b === 0)).toHaveLength(count);
    expect(new Set(live.filter(i => i.opcode === Opcode.JUMPXEQKN).map(i => i.aux)).size).toBe(count);
  },
);

it.each([
  ["peeled-inner-reset", "peeled-inner-reset", Opcode.LOADK, 4, 1],
  ["peeled-inner-reset", "different-inner-reset", Opcode.LOADK, 4, 2],
  ["peeled-concat", "peeled-concat", Opcode.CONCAT, 5, 1],
  ["peeled-concat", "different-concat-prefix", Opcode.CONCAT, 5, 2],
] as const)("preserves localized literal and concat input differences (%s/%s)", (family, id, op, reg, count) => {
  const bytes = readFileSync(new URL(`./fixtures/${family}/${id}.luauc`, import.meta.url));
  const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
  const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
  const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
  expect(live.filter(i => i.opcode === op && i.a === reg)).toHaveLength(count);
});

it.each(["same", "different bypass", "different operand", "native poll"] as const)(
  "preserves both the continuing and early exiting edges of peeled for guards (%s)", variant => {
    const { module } = decode(proto({
      numParams: 7,
      constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 3),
        ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 16),
        abc(Opcode.NEWTABLE, 4), 0,
        ad(Opcode.JUMPIF, 6, 2), ad(Opcode.JUMP, 0, 12), abc(Opcode.RETURN, 0, 2),
        abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 8),
        abc(Opcode.NEWTABLE, 4), 0,
        ad(Opcode.JUMPIF, variant === "different operand" ? 5 : 6, -6),
        ad(variant === "native poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0,
          variant === "different bypass" ? 3 : 4),
        abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1),
        abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const original = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(original, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 11)?.jumpTarget).toBe(variant === "same" ? 5 : 13);
    expect(linked === original).toBe(variant !== "same");
  },
);

it.each(["same", "different polarity", "different register", "different taken edge"] as const)(
  "does not mix up the ordered comparisons in copied openings (%s)", variant => {
    const { module } = decode(proto({
      numParams: 7,
      constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 18),
        abc(Opcode.NEWTABLE, 4), 0, ad(Opcode.JUMPIFLT, 5, 3), 6,
        ad(Opcode.JUMP, 0, 13), abc(Opcode.RETURN, 0, 2),
        abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 9),
        abc(Opcode.NEWTABLE, 4), 0,
        ad(variant === "different polarity" ? Opcode.JUMPIFNOTLT : Opcode.JUMPIFLT,
          5, variant === "different taken edge" ? 5 : -6), variant === "different register" ? 0 : 6,
        ad(Opcode.JUMP, 0, 4), abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1),
        abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(variant === "same" ? 5 : 14);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same", "different lookup", "uncoupled setup", "poll"] as const)(
  "preserves a copied value prefix before the same nested iterator (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, maxStackSize: 10, constants: strings("probe", "other"),
      instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 13),
        abc(Opcode.MOVE, 4, 0), abc(Opcode.GETGLOBAL, 8), 0,
        ad(variant === "uncoupled setup" ? Opcode.JUMP : Opcode.FORGPREP, 5, 1),
        abc(Opcode.NOP, 0), ad(Opcode.FORGLOOP, 5, -2), 1,
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 4),
        abc(Opcode.MOVE, 4, 0), abc(Opcode.GETGLOBAL, 8), variant === "different lookup" ? 1 : 0,
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.RETURN, 0, 1),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const patched = linkNumericStepEntries(p, module.prototypes);
    expect(patched.instructions.find(i => i.pc === 11)?.jumpTarget).toBe(variant === "same" ? 4 : 13);
    expect(patched === p).toBe(variant !== "same");
  },
);
