import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression } from "../ast/Ast.js";
import { BuiltinFunction, Opcode } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";

type Table = Extract<Expression,{kind:"table"}>;

/** A native fastcall fills two adjacent argument slots with their private
 * table literals before loading the fallback callee. Recover those arguments
 * without moving a lookup past arbitrary work or relabeling an escaped table. */
export function recoverNativeMetatableArguments(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const hasPackets = new Set(raw.prototypes.filter(p => p.instructions.some(i =>
    i.opcode === Opcode.FASTCALL2 && i.a === BuiltinFunction.SETMETATABLE)).map(p => p.id));
  if (!hasPackets.size) return ast;
  const {bindings, globalWrites} = analyzeBindings(ast.body);
  if (globalWrites.has("setmetatable")) return ast;
  const byRead = new Map(bindings.flatMap(b => b.reads.map(r => [r.node as Expression,b] as const)));
  const tableOf = (binding: LexicalBinding | undefined): Table | undefined => {
    if (!binding || binding.captured || binding.writes.length !== 0 || binding.reads.length !== 1) return;
    const d = binding.declaration;
    if (d.kind !== "local" || d.names.length !== 1 || d.values.length !== 1 ||
        d.definition?.debugName || d.debugDeclaration) return;
    const table = d.values[0];
    if (table?.kind === "table" && table.nativeTableSite && table.fields.length > 0 && table.fields.length <= 8) return table;
  };
  for (const secondBinding of bindings) {
    const second = tableOf(secondBinding), read = secondBinding.reads[0];
    if (!second || !read) continue;
    const id = second.nativeTableSite!.ownerProtoId;
    if (!hasPackets.has(id)) continue;
    const consumer = read.statement, owner = secondBinding.scope;
    if (read.scope !== owner || consumer.kind !== "return" || consumer.values.length !== 1) continue;
    const returned = consumer.values[0];
    const scalar = returned?.kind === "paren";
    const call = scalar ? returned.expression : returned;
    if (call?.kind !== "call" || call.callee.kind !== "identifier" || call.callee.name !== "setmetatable" ||
        byRead.has(call.callee) || call.open || call.preserveBoundary || call.evaluation?.ownerProtoId !== id ||
        call.args.length !== 2 || call.args[1] !== read.node) continue;
    const firstBinding = byRead.get(call.args[0]!);
    const first = tableOf(firstBinding);
    if (!first || !firstBinding || firstBinding.scope !== owner || firstBinding.reads[0]?.scope !== owner ||
        first.nativeTableSite!.ownerProtoId !== id) continue;
    const at = owner.statements.indexOf(consumer);
    if (at < 2 || owner.statements[at - 1] !== secondBinding.declaration ||
        owner.statements[at - 2] !== firstBinding.declaration) continue;
    const normal = normalized.prototypes[id], proto = raw.prototypes[id];
    if (!normal || !proto) continue;
    const origin = (pc: number) => {
      const i = normal.instructions.find(op => op.pc === pc);
      return i?.originalPc ?? i?.pc;
    };
    const firstPc = origin(first.nativeTableSite!.pc), secondPc = origin(second.nativeTableSite!.pc),
      invokePc = origin(call.evaluation.pc);
    if (firstPc === undefined || secondPc === undefined || invokePc === undefined) continue;
    const a = proto.instructions.findIndex(i => i.pc === firstPc), b = proto.instructions.findIndex(i => i.pc === secondPc),
      end = proto.instructions.findIndex(i => i.pc === invokePc);
    if (a < 0 || b <= a || end <= b+2 || end-a > 80) continue;
    const callOp = proto.instructions[end]!, load = proto.instructions[end-1], fast = proto.instructions[end-2];
    const tail = proto.instructions[end+1];
    const base = callOp.a;
    const symbol = load && proto.constants[load.d];
    if (callOp.opcode !== Opcode.CALL || callOp.b !== 3 || callOp.c !== (scalar ? 2 : 0) ||
        load?.opcode !== Opcode.GETIMPORT || load.a !== base ||
        symbol?.kind !== "import" || symbol.path.length !== 1 || symbol.path[0] !== "setmetatable" ||
        fast?.opcode !== Opcode.FASTCALL2 || fast.a !== BuiltinFunction.SETMETATABLE ||
        fast.b !== base+1 || fast.aux !== base+2 || fast.jumpTarget !== tail?.pc ||
        tail?.opcode !== Opcode.RETURN || tail.b !== (scalar ? 2 : 0) || tail.a !== base ||
        proto.instructions.some(i => (i.pc < firstPc || i.pc > invokePc) &&
          i.jumpTarget !== undefined && i.jumpTarget > firstPc && i.jumpTarget <= invokePc)) continue;

    const tableLane = (table: Table, slot: number, start: number, stop: number, meta: boolean): boolean => {
      const init = proto.instructions[start]!;
      if (init.a !== slot || table.nativeTableSite?.register !== slot ||
          (init.opcode !== Opcode.NEWTABLE && init.opcode !== Opcode.DUPTABLE) ||
          proto.locals.some(l => l.register === slot && l.startPc <= invokePc && l.endPc > init.pc)) return false;
      const names: string[] = [];
      let closureRegister: number | undefined;
      for (const step of proto.instructions.slice(start+1,stop)) {
        if (step.opcode === Opcode.SETTABLEKS) {
          const key = proto.constants[step.constantIndex ?? -1];
          if (step.b !== slot || key?.kind !== "string" || names.includes(key.value) ||
              (closureRegister !== undefined) !== (table.fields[names.length]?.value.kind === "function-expr") ||
              (closureRegister !== undefined && step.a !== closureRegister)) return false;
          names.push(key.value);
          closureRegister = undefined;
        } else if (meta && (step.opcode === Opcode.NEWCLOSURE || step.opcode === Opcode.DUPCLOSURE) && closureRegister === undefined) {
          const f = table.fields[names.length]?.value;
          if (f?.kind !== "function-expr" || f.creationSite?.ownerProtoId !== id ||
              origin(f.creationSite.pc) !== step.pc || f.debugName !== table.fields[names.length]?.name) return false;
          closureRegister = step.a;
        } else if (meta && closureRegister !== undefined && step.opcode === Opcode.CAPTURE) {
          if (step.capture?.source === base+1 || step.capture?.source === base+2) return false;
        } else if ((step.opcode !== Opcode.LOADNIL && step.opcode !== Opcode.LOADN &&
            step.opcode !== Opcode.LOADB && step.opcode !== Opcode.LOADK && step.opcode !== Opcode.MOVE) ||
            step.jumpTarget !== undefined || step.uses.includes(slot) || step.defs.includes(slot) || closureRegister !== undefined) return false;
      }
      return closureRegister === undefined && names.length === table.fields.length && table.fields.every((field,j) =>
        !field.key && !field.list && field.name === names[j] &&
        (field.value.kind === "identifier" || field.value.kind === "literal" || meta && field.name!.startsWith("__") &&
          field.value.kind === "function-expr"));
    };
    if (!tableLane(first,base+1,a,b,false) || !tableLane(second,base+2,b,end-2,true)) continue;
    const rebuilt: Expression = {...call,args:[first,second]};
    owner.statements.splice(at-2,3,{...consumer,values:[scalar ? {...returned,expression:rebuilt} : rebuilt]});
  }
  return ast;
}
