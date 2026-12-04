import {block, type Block, type Chunk, type FunctionDeclaration, type FunctionExpression, type Statement} from "../ast/Ast.js";
import {negateTest} from "../ast/StructureRefinement.js";
import {buildControlFlowGraph, type ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

type Fn=FunctionDeclaration|FunctionExpression;

function soleRootClosure(stmts:readonly Statement[]):Fn|undefined {
  const pending:unknown[]=[...stmts];
  let found:Fn|undefined,budget=1800;
  while(pending.length) {
    if (--budget<0) return;
    const node=pending.pop();
    if (!node||typeof node!=="object") continue;
    const fn=node as Fn;
    if (fn.kind==="function-decl"||fn.kind==="function-expr") {
      if (found) return;
      found=fn;continue;
    }
    for (const value of Object.values(node)) pending.push(value);
  }
  return found;
}

/** Terminal guard reshaping may move a small original return after an
 * otherwise terminal body, reversing the compiler's prototype order.
 * Restore the original order only when the two original sibling terminal
 * lanes directly contain the same private closure sites. */
export function restoreNativeReturnArmOrder(ast:Chunk, raw:BytecodeModule, normal:BytecodeModule):void {
  if (raw.typesVersion<2) return;
  const typed=new Set(raw.prototypes.filter(p=>p.numUpvalues&&nativeUpvalueTypes(p,raw.typesVersion)?.length).map(p=>p.id));
  if (!typed.size) return;
  const cache=new Map<number,{layout:Map<number,number>; cfg:ControlFlowGraph}>();
  const reorder=(body:Block)=>{
    const stmts=body.statements;
    if (stmts.at(-1)?.kind!=="return") return;
    for (let i=Math.max(0,stmts.length-6);i<stmts.length-1;i++){
      const guard=stmts[i];
      if (guard?.kind!=="if"||guard.branches.length||guard.alternate||
          guard.consequent.statements.at(-1)?.kind!=="return") continue;
      const tail=stmts.slice(i+1);
      if (tail.slice(0,-1).some(s=>s.kind!=="local"&&s.kind!=="expression-stmt"&&s.kind!=="assign")) continue;
      const earlier=soleRootClosure(tail)?.creationSite, later=soleRootClosure(guard.consequent.statements)?.creationSite;
      if (!earlier||!later||earlier.ownerProtoId!==later.ownerProtoId||earlier.pc>=later.pc) continue;
      const id=earlier.ownerProtoId, proto=raw.prototypes[id], normalized=normal.prototypes[id];
      if (!proto||!normalized||proto.instructions.length>768) continue;
      let c=cache.get(id);
      if (!c) {
        c={layout:new Map(normalized.instructions.map(ins=>[ins.pc,ins.originalPc??ins.pc])),cfg:buildControlFlowGraph(proto)};
        cache.set(id,c);
      }
      const earlyPc=c.layout.get(earlier.pc), latePc=c.layout.get(later.pc);
      if (earlyPc===undefined||latePc===undefined||earlyPc>=latePc) continue;
      const earlyBlock=c.cfg.blockOfPc.get(earlyPc), lateBlock=c.cfg.blockOfPc.get(latePc);
      if (earlyBlock===undefined||lateBlock===undefined||earlyBlock===lateBlock) continue;
      const x=c.cfg.blocks[earlyBlock]!,y=c.cfg.blocks[lateBlock]!;
      if (x.unreachable||y.unreachable||x.predecessors.length!==1||y.predecessors.length!==1||
          x.predecessors[0]!==y.predecessors[0]||x.successors.length||y.successors.length||
          x.instructions.at(-1)?.opcode!==Opcode.RETURN||y.instructions.at(-1)?.opcode!==Opcode.RETURN) continue;
      const gate=c.cfg.blocks[x.predecessors[0]!]!;
      if (gate.successors.length!==2||gate.fallthrough!==x.id||gate.branch!==y.id) continue;
      const earlyOp=x.instructions.find(ins=>ins.pc===earlyPc),lateOp=y.instructions.find(ins=>ins.pc===latePc);
      const template=proto.constants[earlyOp?.constantIndex??-1];
      const earlyId=earlyOp?.opcode===Opcode.NEWCLOSURE?proto.childProtoIds[earlyOp.d]:
        earlyOp?.opcode===Opcode.DUPCLOSURE&&template?.kind==="closure"?template.protoId:undefined;
      const lateId=lateOp?.opcode===Opcode.NEWCLOSURE?proto.childProtoIds[lateOp.d]:undefined;
      if (earlyId===undefined||lateId===undefined||raw.prototypes[earlyId]?.numUpvalues!==0||!typed.has(lateId)) continue;
      // Keep each terminal arm in its own scope: no capture, local lifetime,
      // short-circuit test, or multiple return has to be re-expressed.
      body.statements=[...stmts.slice(0,i),{...guard,test:negateTest(guard.test),consequent:block(tail),
        alternate:guard.consequent}];
      return;
    }
  };
  const todo:unknown[]=[ast.body];
  let budget=110000;
  while(todo.length&&budget-->0) {
    const node=todo.pop();
    if (!node||typeof node!=="object") continue;
    const fn=node as Fn;
    if (fn.kind==="function-expr"||fn.kind==="function-decl") reorder(fn.body);
    for (const value of Object.values(node)) todo.push(value);
  }
}
