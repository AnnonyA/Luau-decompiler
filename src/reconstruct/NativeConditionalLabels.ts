import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

const branches=new Set([Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,
  Opcode.JUMPIFLT,Opcode.JUMPIFLE,Opcode.JUMPIFNOTLT,Opcode.JUMPIFNOTLE,
  Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
const values=new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,
  Opcode.LOADKX,Opcode.GETUPVAL,Opcode.GETTABLEKS,Opcode.GETTABLEN]);

/** Debug information names the lexical result after the join, not the
 * first writer or test branching into the two scalar result slots. */
export function recoverNativeConditionalLabels(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.locals.some(l=>l.startPc>0)&&
      p.instructions.some(i=>branches.has(i.opcode))))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(x=>globals.has(x)))return ast;
  const names=new Set([...globals,...bindings.map(b=>b.name)]);
  const refs=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of b.reads){
    const prev=refs.get(node);refs.set(node,prev===undefined||prev===b?b:null);
  }
  const stack:unknown[]=[ast.body];
  for(let fuel=80_000;stack.length;fuel--){
    if(!fuel)return ast;
    const x=stack.pop();if(!x||typeof x!=="object")continue;
    for(const [key,v] of Object.entries(x)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(key)){
        for(const s of Array.isArray(v)?v:[v])if(typeof s==="string")
          for(const label of s.match(/[A-Za-z_]\w*/g)??[])names.add(label);
      }else if(v&&typeof v==="object")stack.push(v);
    }
  }
  const edits=new Map<object,object>();
  for(const b of bindings){
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||d.debugDeclaration||d.slotDefinitions||
      !d.definition||d.definition.debugName||b.writes.length||!b.reads.length||
      b.reads.some(r=>r.declarationRoot||refs.get(r.node)!==b))continue;
    const ex=d.values[0]!;
    if(ex.kind!=="if-expr"||ex.branches.length)continue;
    const owner=d.definition.prototypeId,reg=d.definition.register,p=raw.prototypes[owner],n=normal.prototypes[owner];
    if(!p?.lineInfo||!n)continue;
    const ni=n.instructions.find(i=>i.pc===d.definition!.pc);
    const at=p.instructions.findIndex(i=>i.pc===(ni?.originalPc??ni?.pc));
    const [check,yes,skip,no,join]=at<0?[]:p.instructions.slice(at,at+5);
    if(!check||!yes||!skip||!no||!join||!branches.has(check.opcode)||
      check.jumpTarget!==no.pc||skip.opcode!==Opcode.JUMP||skip.jumpTarget!==join.pc||
      [yes,no].some(i=>!values.has(i.opcode)||i.jumpTarget!==undefined||i.defs.length!==1||i.defs[0]!==reg||
        i.uses.includes(reg))||check.uses.includes(reg)||
      p.instructions.some(i=>i!==check&&i!==skip&&i.jumpTarget!==undefined&&i.jumpTarget>check.pc&&i.jumpTarget<=join.pc))continue;
    const line=lineAt(p,check.pc);
    if(line===undefined||line<=0||[yes,skip,no].some(i=>lineAt(p,i.pc)!==line)||
      (lineAt(p,join.pc)??line)<=line)continue;
    const entries=p.locals.filter(l=>l.register===reg&&l.startPc<=join.pc&&l.endPc>check.pc);
    const local=entries.length===1?entries[0]:undefined;
    if(!local||local.startPc!==join.pc||!isValidIdentifier(local.name)||names.has(local.name)||
      !p.instructions.some(i=>i.pc>=join.pc&&i.pc<local.endPc&&i.uses.includes(reg))||
      p.instructions.some(i=>i.pc>=join.pc&&i.pc<local.endPc&&i.defs.includes(reg)))continue;
    if(b.captured) {
      const captures=p.instructions.filter(i=>i.pc>=join.pc&&i.pc<local.endPc&&
        i.opcode===Opcode.CAPTURE&&i.a!==CaptureType.UPVAL&&i.b===reg);
      if(!captures.length||captures.some(i=>i.a!==CaptureType.VAL))continue;
    }
    names.add(local.name);
    edits.set(d.names,[local.name]);
    for(const r of b.reads)edits.set(r.node,{...r.node,name:local.name});
  }
  return edits.size?replaceReferences(ast,edits):ast;
}
