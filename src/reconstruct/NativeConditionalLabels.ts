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
    if(ex.kind!=="if-expr"&&!(ex.kind==="binary"&&(ex.op==="or"||ex.op==="and"))||
      ex.kind==="if-expr"&&ex.branches.length)continue;
    const owner=d.definition.prototypeId,reg=d.definition.register,p=raw.prototypes[owner],n=normal.prototypes[owner];
    if(!p?.lineInfo||!n)continue;
    const ni=n.instructions.find(i=>i.pc===d.definition!.pc);
    const code=p.instructions,at=code.findIndex(i=>i.pc===(ni?.originalPc??ni?.pc));
    const check=code[at];
    if(!check)continue;
    let join;
    if(ex.kind==="if-expr"){
      const [,yes,skip,no,end]=code.slice(at,at+5);
      if(!yes||!skip||!no||!end||!branches.has(check.opcode)||
        check.jumpTarget!==no.pc||skip.opcode!==Opcode.JUMP||skip.jumpTarget!==end.pc||
        [yes,no].some(i=>!values.has(i.opcode)||i.jumpTarget!==undefined||i.defs.length!==1||i.defs[0]!==reg||
          i.uses.includes(reg))||check.uses.includes(reg)||
        code.some(i=>i!==check&&i!==skip&&i.jumpTarget!==undefined&&i.jumpTarget>check.pc&&i.jumpTarget<=end.pc))continue;
      const line=lineAt(p,check.pc);
      if(line===undefined||line<=0||[yes,skip,no].some(i=>lineAt(p,i.pc)!==line)||(lineAt(p,end.pc)??line)<=line)continue;
      join=end;
    }else{
      // A copied formal branches over a single eager fallback call into
      // the exact same register. Resolve the other argument from its
      // active native lexical lane, not a pooled name at a later site.
      if(ex.left.kind!=="identifier"||ex.right.kind!=="call"||ex.right.open||
        ex.right.callee.kind!=="identifier"||ex.right.args.length!==1||
        ex.right.args[0]?.kind!=="identifier"||refs.has(ex.right.callee)||
        ex.right.evaluation?.ownerProtoId!==p.id)continue;
      const target=code.findIndex(i=>i.pc===check.jumpTarget);
      const end=code[target],copy=code[at-1],call=code[target-1];
      if(!end||target<=at+2||target-at>6||copy?.opcode!==Opcode.MOVE||copy.a!==reg||copy.b===reg||
        check.opcode!==(ex.op==="or"?Opcode.JUMPIF:Opcode.JUMPIFNOT)||check.a!==reg||
        !call||(call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.a!==reg||call.b!==2||call.c!==2)continue;
      const fallbackPc=ex.right.evaluation.pc;
      const callNormal=n.instructions.find(i=>i.pc===fallbackPc);
      if(!callNormal||(callNormal.originalPc??callNormal.pc)!==call.pc)continue;
      const lane=code.slice(at+1,target-1);
      const loads=lane.filter(i=>i.a===reg&&(i.opcode===Opcode.GETGLOBAL||i.opcode===Opcode.GETIMPORT));
      const moves=lane.filter(i=>i.opcode===Opcode.MOVE&&i.a===reg+1);
      const sym=loads[0]&&p.constants[loads[0].constantIndex??-1];
      const builtin=lane.filter(i=>i.opcode===Opcode.FASTCALL1);
      const exactName=(r:number,pc:number,name:string)=>{
        const rows=p.locals.filter(l=>l.register===r&&l.startPc<=pc&&l.endPc>pc);
        return rows.length===1&&rows[0]!.name===name;
      };
      if(loads.length!==1||moves.length!==1||builtin.length>1||lane.length!==2+builtin.length||
        (sym?.kind==="string"?sym.value:sym?.kind==="import"&&sym.path.length===1?sym.path[0]:undefined)!==ex.right.callee.name||
        !exactName(copy.b,copy.pc,ex.left.name)||!exactName(moves[0]!.b,moves[0]!.pc,ex.right.args[0].name)||
        builtin.some(i=>i.b!==moves[0]!.b||i.jumpTarget!==end.pc)||
        code.some(i=>i!==check&&!builtin.includes(i)&&i.jumpTarget!==undefined&&i.jumpTarget>copy.pc&&i.jumpTarget<=end.pc))continue;
      const line=lineAt(p,check.pc);
      if(!line||[copy,...lane,call].some(i=>lineAt(p,i.pc)!==line)||(lineAt(p,end.pc)??line)<=line)continue;
      join=end;
    }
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
