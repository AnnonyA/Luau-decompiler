import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** The first LOADB of a short-circuit boolean initializer can precede
 * its authentic debug lifetime. Use the joined range only for a proved
 * scalar packet; a name on an unrelated scratch slot or competing local
 * debug record is not provenance. */
export function recoverNativeScopedFlagNames(ast:Chunk, normal:BytecodeModule, raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.locals.some(l=>l.startPc>0)&&
    p.instructions.some(i=>i.opcode===Opcode.LENGTH)))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(x=>globals.has(x)))return ast;
  const refs=new Map<Expression,LexicalBinding|null>();
  const taken=new Set([...globals,...bindings.map(b=>b.name)]);
  for(const b of bindings){
    for(const {node} of [...b.reads,...b.writes]){
      const prior=refs.get(node);refs.set(node,prior===undefined||prior===b?b:null);
    }
  }
  const typeWords=new Set<string>(), queue:unknown[]=[ast.body];
  for(let fuel=80_000;queue.length;fuel--){
    if(fuel===0)return ast;
    const value=queue.pop();
    if(!value||typeof value!=="object")continue;
    for(const [k,v] of Object.entries(value)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const part of Array.isArray(v)?v:[v])if(typeof part==="string")
          for(const name of part.match(/[A-Za-z_]\w*/g)??[])typeWords.add(name);
      }else if(v&&typeof v==="object")queue.push(v);
    }
  }
  const edits=new Map<object,object>();
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      !decl.definition||decl.definition.debugName||b.captured||b.writes.length||!b.reads.length||
      typeWords.has(b.name)||b.reads.some(r=>r.declarationRoot||refs.get(r.node)!==b))continue;
    const ex=decl.values[0];
    if(ex?.kind!=="binary"||ex.op!=="and")continue;
    const {left,right}=ex;
    if(left.kind!=="binary"||left.op!=="=="||left.right.kind!=="literal"||left.right.value!=="table"||
      left.left.kind!=="call"||left.left.callee.kind!=="identifier"||left.left.callee.name!=="type"||
      refs.has(left.left.callee)||globals.has("type")!==true||left.left.args.length!==1||
      right.kind!=="binary"||right.op!==">"||right.right.kind!=="literal"||right.right.value!==0||
      right.left.kind!=="unary"||right.left.op!=="#"||right.left.argument.kind!=="identifier"||
      left.left.args[0]?.kind!=="identifier")continue;
    const arg=refs.get(right.left.argument);
    if(!arg||refs.get(left.left.args[0])!==arg||arg===b)continue;
    const id=decl.definition.prototypeId, reg=decl.definition.register, ev=left.left.evaluation;
    const p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n||ev?.ownerProtoId!==id)continue;
    const origin=(pc:number)=>{const i=n.instructions.find(s=>s.pc===pc);return i?.originalPc??i?.pc;};
    const start=p.instructions.findIndex(i=>i.pc===origin(decl.definition!.pc));
    const entry=p.instructions[start],callIndex=p.instructions.findIndex(i=>i.pc===origin(ev.pc)),call=p.instructions[callIndex];
    if(entry?.opcode!==Opcode.LOADB||entry.a!==reg||entry.b!==0||entry.c!==0||callIndex<=start||
       callIndex-start>5||call?.call?.argumentCount!==1||call.call.resultCount!==1)continue;
    const move=p.instructions.slice(start,callIndex).find(i=>i.opcode===Opcode.MOVE&&i.a===call.a+1);
    if(!move||move.b===reg)continue;
    let at=callIndex+1;
    const isConstant=(op:typeof call,value:unknown)=>{
      const symbol=op?.constantIndex===undefined?undefined:p.constants[op.constantIndex];
      return (op?.opcode===Opcode.LOADN&&op.d===value)||!!symbol&&"value" in symbol&&Object.is(symbol.value,value);
    };
    const compareLoad=p.instructions[at];
    if(compareLoad?.opcode===Opcode.LOADK&&isConstant(compareLoad,"table"))at++;
    const [typeTest,len,zero,positive,no,yes,join]=p.instructions.slice(at,at+7);
    const testString=typeTest?.constantIndex===undefined?undefined:p.constants[typeTest.constantIndex];
    const typeMatches=typeTest?.opcode===Opcode.JUMPIFNOTEQ&&typeTest.a===call.a&&
      compareLoad?.opcode===Opcode.LOADK&&typeTest.aux===compareLoad.a||
      typeTest?.opcode===Opcode.JUMPXEQKS&&typeTest.a===call.a&&
      ((typeTest.aux??0)>>>31)===1&&testString?.kind==="string"&&testString.value==="table";
    if(!typeMatches||!join||typeTest?.jumpTarget!==join.pc||
      len?.opcode!==Opcode.LENGTH||len.b!==move.b||!zero||!isConstant(zero,0)||
      positive?.opcode!==Opcode.JUMPIFLT||positive.a!==zero.a||positive.aux!==len.a||positive.jumpTarget!==yes?.pc||
      no?.opcode!==Opcode.LOADB||no.a!==reg||no.b!==0||no.jumpTarget!==join.pc||
      yes?.opcode!==Opcode.LOADB||yes.a!==reg||yes.b!==1||yes.c!==0||
      p.instructions.slice(start+1,at+4).some(i=>i.uses.includes(reg)||i.defs.includes(reg)))continue;
    const line=lineAt(p,entry.pc);
    if(line===undefined||line<=0||lineAt(p,yes.pc)!==line||lineAt(p,join.pc)===line)continue;
    const slots=p.locals.filter(l=>l.register===reg&&l.startPc<=join.pc&&l.endPc>entry.pc);
    const slot=slots.length===1?slots[0]:undefined;
    if(!slot||slot.startPc!==join.pc||!isValidIdentifier(slot.name)||taken.has(slot.name)||
      typeWords.has(slot.name)||p.locals.some(l=>l!==slot&&l.name===slot.name&&l.startPc>=entry.pc&&l.startPc<slot.endPc)||
      p.instructions.some(i=>i.pc>=join.pc&&i.pc<slot.endPc&&i.defs.includes(reg))||
      !p.instructions.some(i=>i.pc>=join.pc&&i.pc<slot.endPc&&
         (i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)&&i.a===reg))continue;
    taken.add(slot.name);
    edits.set(decl.names,[slot.name]);
    for(const {node} of b.reads)edits.set(node,{...node,name:slot.name});
  }
  return edits.size?replaceReferences(ast,edits):ast;
}
