import { block, cloneAst, ident, type Block, type Chunk, type Expression, type Statement } from "../ast/Ast.js";
import { forEachChildExpression } from "../ast/AstWalk.js";
import { analyzeBindings } from "../analysis/Bindings.js";
import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { successors } from "../decode/InstructionEdges.js";
import { CaptureType, Opcode, isFastCall } from "../decode/Opcode.js";
import type { BytecodeModule, Prototype } from "../decode/Prototype.js";

type Call = Extract<Expression, {kind: "call" | "method-call"}>;

function unparen(value: Expression): Expression {
  while (value.kind === "paren") value = value.expression;
  return value;
}
function weakValueTable(value: Expression | undefined): boolean {
  if (!value) return false;
  const expr = unparen(value);
  if (expr.kind !== "call" || expr.open || expr.callee.kind !== "identifier" || expr.callee.name !== "setmetatable") return false;
  const meta = expr.args[1];
  return meta?.kind === "table" && meta.fields.length === 1 && meta.fields[0]?.name === "__mode" &&
    meta.fields[0].value.kind === "literal" && typeof meta.fields[0].value.value === "string" &&
    meta.fields[0].value.value.includes("v");
}

function nextCall(statement: Statement): Call | undefined {
  if (statement.kind !== "expression-stmt") return undefined;
  const found: Call[] = [];
  let complete = true;
  const visit = (expr: Expression): void => {
    if (expr.kind === "call" || expr.kind === "method-call") {
      if (!expr.evaluation || expr.open) complete = false;
      found.push(expr);
    }
    // A call in a skipped arm is not a physical frontier for the statement.
    if (expr.kind === "if-expr" || (expr.kind === "binary" && (expr.op === "and" || expr.op === "or") &&
        expr.right.kind !== "identifier")) complete = false;
    forEachChildExpression(expr, visit);
  };
  visit(statement.expression);
  return complete ? found.sort((a,b) => a.evaluation!.pc-b.evaluation!.pc)[0] : undefined;
}

const harmlessSetup = new Set([Opcode.NOP, Opcode.MOVE, Opcode.GETUPVAL, Opcode.LOADNIL, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.LOADB]);

/** Follow every forward lane from the fixed producer through the next call.
 * Reject an open activation, REF/VAL alias capture, unclear aliases or cycles.
 * A fixed call resets the active window; slots below its top remain roots. */
function proveRelease(proto: Prototype, producerPc: number, register: number, call: Call): DecodedInstruction | undefined | false {
  const ev = call.evaluation!;
  const instructions = proto.instructions, at = new Map(instructions.map((i,n) => [i.pc,n]));
  const start = at.get(producerPc), end = at.get(ev.pc);
  if (start === undefined || end === undefined || end <= start || end - start > 48) return false;
  const producer = instructions[start]!, barrier = instructions[end]!;
  const refSlots = new Set(instructions.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  if (producer.call?.resultCount !== 1 || producer.a !== register ||
      !barrier.call || typeof barrier.call.argumentCount !== "number" || barrier.b === 0 ||
      refSlots.has(register)) return false;
  const setupPcs = ev.operandPcs.filter((pc): pc is number => pc !== undefined && pc > producerPc && pc < ev.pc);
  const setupStarts = Math.min(ev.pc, ...setupPcs);
  const graph = new Map<number,Set<number>>([[start + 1, new Set([register])]]);
  let savedLookup: DecodedInstruction | undefined;
  let reached = false;
  for (let n = start + 1; n <= end; n++) {
    const alias = graph.get(n);
    if (!alias) continue;
    const i = instructions[n]!;
    if (n === end) {
      if ([...alias].some(r => r < barrier.a + barrier.b)) return false;
      reached = true;
      continue;
    }
    const readsAlias = i.uses.some(r => alias.has(r));
    if (isFastCall(i.opcode) || i.opcode === Opcode.RETURN || i.opcode === Opcode.NATIVECALL ||
        i.opcode === Opcode.BREAK || i.opcode === Opcode.JUMPBACK ||
        (i.capture && i.capture.type !== CaptureType.UPVAL && alias.has(i.capture.source)) ||
        (i.opcode === Opcode.GETVARARGS && i.b === 0) || (i.opcode === Opcode.SETLIST && i.c === 0)) return false;
    if (i.pc >= setupStarts && !harmlessSetup.has(i.opcode)) {
      // A global callee lookup can itself run user code. Evaluate it before
      // closing the scope, but only when it is the very first setup and is the
      // physical write that replaces the root. Subsequent field reads are then
      // safe provided no aliases are left in the VM.
      if (i.pc === setupStarts && i.pc === ev.operandPcs[0] && call.kind === "call" &&
          call.callee.kind === "identifier" && (i.opcode === Opcode.GETIMPORT || i.opcode === Opcode.GETGLOBAL) &&
          i.a === register && alias.has(register) &&
          [...alias].every(r => r === register || r >= barrier.a + barrier.b)) savedLookup = i;
      else if (alias.size !== 0 || readsAlias) return false;
    }
    if (i.call) {
      if (i.b === 0 || i.c === 0 || (readsAlias && i.call.resultCount !== 0)) return false;
      // A previous call's smaller active top does not by itself prove its
      // stale upper slots will stay dead after that call returns.
    }
    for (const r of i.defs) alias.delete(r);
    if (readsAlias) {
      if (i.opcode === Opcode.MOVE) alias.add(i.a);
      else if (i.opcode === Opcode.NAMECALL || i.opcode === Opcode.NAMECALLUDATA) {
        // Both the returned method and receiver can reference the object.
        alias.add(i.a); alias.add(i.a + 1);
      }
      else if (i.opcode !== Opcode.SETTABLEKS && i.opcode !== Opcode.SETTABLE && i.opcode !== Opcode.SETTABLEN &&
          i.opcode !== Opcode.JUMPIF && i.opcode !== Opcode.JUMPIFNOT && !i.call) return false;
    }
    if ([...alias].some(r => refSlots.has(r))) return false;
    // Apply the union at joins: an alias present on any lane remains possible.
    const targets = successors(i,instructions[n+1]?.pc);
    if (!targets.length) return false;
    for (const target of targets) {
      const next = at.get(target);
      if (next === undefined || next <= n || next > end) return false;
      let state=graph.get(next);
      if (!state) graph.set(next,state=new Set());
      for (const r of alias) state.add(r);
    }
  }
  return reached ? savedLookup : false;
}

/** Recovered inlined temporaries must not keep a weakly stored object alive
 * across a call where the native function has already discarded its slot. */
export function releaseWeakResultScopes(ast: Chunk, module: BytecodeModule): Chunk {
  if (!module.prototypes.some(p => p.constants.some(c => c.kind === "string" && c.value === "__mode"))) return ast;
  const value = cloneAst(ast);
  const names=new Set<string>();
  const scanNames=(x:unknown):void=>{if(!x||typeof x!=="object")return; if(Array.isArray(x)){x.forEach(scanNames);return;} for(const v of Object.values(x)) {if(typeof v==="string")names.add(v);else scanNames(v);}};
  scanNames(value);
  const fresh=()=>{let n="observer"; for(let i=2;names.has(n);i++)n="observer"+i;names.add(n);return n;};
  const visit=(x:unknown):void=>{
    if(!x||typeof x!=="object")return;
    if(Array.isArray(x)){x.forEach(visit);return;}
    for(const child of Object.values(x))visit(child);
    if((x as Block).kind==="block") rewrite(x as Block);
  };
  const rewrite=(body:Block):void=>{
    if (!body.statements.some(s=>s.kind==="local" && s.values.some(weakValueTable))) return;
    const {bindings} = analyzeBindings(body);
    const owner=new Map<object,number>();
    const index=(x:unknown,i:number):void=>{if(!x||typeof x!=="object")return;owner.set(x,i);Object.values(x).forEach(y=>index(y,i));};
    body.statements.forEach((s,i)=>index(s,i));
    const weak = bindings.filter(b=>b.scope===body && b.declaration.kind==="local" && b.declaration.values.some(weakValueTable) && !b.writes.length);
    for(const b of bindings){
      const d=b.declaration;
      if(b.scope!==body || b.captured || b.writes.length || d.kind!=="local" || !d.definition ||
          d.names.length!==1 || d.values.length!==1 || !b.reads.length) continue;
      const i=owner.get(d)!;
      const j=Math.max(...b.reads.map(r=>owner.get(r.statement)??Infinity));
      if (!Number.isFinite(j) || j<=i || j-i>8) continue;
      const consumer=body.statements[j+1];
      if (!consumer) continue;
      const call=nextCall(consumer), source=d.definition;
      if (!call || call.evaluation!.ownerProtoId!==source.prototypeId) continue;
      const stored=b.reads.some(r=>{
        const s=r.statement;
        if(s.kind!=="assign" || s.values.length!==1 || s.values[0]!==r.node || s.targets.length!==1)return false;
        const t=s.targets[0]!;
        const table=t.kind==="property"?t.object:t.kind==="index"?t.table:undefined;
        return table!==undefined && weak.some(w=>w.reads.some(ref=>ref.node===table));
      });
      if(!stored || bindings.some(other=>{
        const origin=owner.get(other.declaration);
        return origin!==undefined && origin>=i && origin<=j &&
          (other.reads.some(r=>(owner.get(r.statement)??Infinity)>j) ||
           other.writes.some(r=>(owner.get(r.statement)??Infinity)>j));
      }))continue;
      const p=module.prototypes[source.prototypeId];
      if(!p)continue;
      const lookup=proveRelease(p,source.pc,source.register,call);
      if(lookup===false)continue;
      const slice=body.statements.slice(i,j+1);
      const prefix:Statement[]=[];
      if(lookup && call.kind==="call"){
        const name=fresh();
        prefix.push({kind:"local",names:[name],values:[]});
        slice.push({kind:"assign",targets:[ident(name)],values:[call.callee]});
        call.callee=ident(name);
      }
      body.statements.splice(i,j-i+1,...prefix,{kind:"do",body:block(slice)});
      break; // The binding/owner index was for the unchanged block.
    }
  };
  visit(value.body);
  return value;
}
