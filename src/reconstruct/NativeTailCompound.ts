import {analyzeBindings} from '../analysis/Bindings.js';
import {ident,type Chunk,type CompoundOperator} from '../ast/Ast.js';
import {Opcode} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';

const opcodes:Partial<Record<CompoundOperator,readonly Opcode[]>>={
  '+':[Opcode.ADD,Opcode.ADDK], '-':[Opcode.SUB,Opcode.SUBK],
  '*':[Opcode.MUL,Opcode.MULK], '/':[Opcode.DIV,Opcode.DIVK], '%':[Opcode.MOD,Opcode.MODK],
};

/** Restore a final update rendered as a second local after a control-flow
 * join. The original writer and final return must use the very same native
 * local range; a genuine shadow local must remain distinct. */
export function recoverNativeTailCompound(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  // A terminal write followed by a separate fixed native return is a
  // cheap prefilter before whole-tree lexical ownership analysis.
  const laneCandidates=new Set(raw.prototypes.filter(p=>p.lineInfo&&p.instructions.some((i,n)=>{
    const next=p.instructions[n+1];
    return i.a===i.b&&next?.opcode===Opcode.RETURN&&next.a===i.a&&next.b===2&&
      Object.values(opcodes).some(ops=>ops.includes(i.opcode))&&
      (lineAt(p,next.pc)??0)>(lineAt(p,i.pc)??0);
  })).map(p=>p.id));
  if(!laneCandidates.size)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const byRead=new Map(bindings.flatMap(b=>b.reads.map(r=>[r.node,b] as const)));
  const byPrototype=new Map<number,Map<number,BytecodeModule['prototypes'][number]['instructions'][number]>>();
  const nativeAt=(id:number,pc:number)=>{
    const p=raw.prototypes[id];
    if(!p)return;
    let lane=byPrototype.get(id);
    if(!lane){lane=new Map(p.instructions.map(i=>[i.pc,i]));byPrototype.set(id,lane);}
    return lane.get(pc);
  };
  for(const created of bindings){
    const decl=created.declaration;
    if(decl.kind!=='local'||!decl.definition?.debugName||decl.names.length!==1||decl.values.length!==1||
       decl.debugDeclaration||decl.slotDefinitions||decl.syntheticLoopTail||created.captured||created.writes.length||
       created.reads.length!==1)continue;
    const value=decl.values[0], tail=created.reads[0]!;
    if(value?.kind!=='binary'||value.left.kind!=='identifier'||!opcodes[value.op as CompoundOperator]||
       tail.statement.kind!=='return'||tail.scope!==created.scope||tail.statement.values[0]!==tail.node||
       tail.statement.values.length!==1)continue;
    const statements=created.scope.statements;
    if(statements.at(-2)!==decl||statements.at(-1)!==tail.statement)continue;
    const previous=byRead.get(value.left), seed=previous?.declaration;
    const update=decl.definition;
    if(!previous||previous===created||previous.scope!==created.scope||previous.captured||
       seed?.kind!=='local'||seed.names.length!==1||!seed.definition||
       seed.definition.debugName!==update.debugName||seed.definition.prototypeId!==update.prototypeId||
       seed.definition.register!==update.register||previous.name!==update.debugName)continue;
    const site=tail.statement.nativeReturn;
    if(site?.prototypeId!==update.prototypeId||!laneCandidates.has(site.prototypeId))continue;
    const proto=raw.prototypes[update.prototypeId];
    const at=normalized.prototypes[update.prototypeId]?.instructions.find(i=>i.pc===site.pc);
    const origin=nativeAt(update.prototypeId,seed.definition.pc), writer=nativeAt(update.prototypeId,update.pc);
    const exit=at&&nativeAt(update.prototypeId,at.originalPc??at.pc);
    if(!proto?.lineInfo||!origin?.defs.includes(update.register)||!writer||!exit||exit.opcode!==Opcode.RETURN||
       exit.b!==2||exit.a!==update.register||!opcodes[value.op as CompoundOperator]!.includes(writer.opcode)||
       writer.a!==update.register||writer.b!==update.register||writer.pc+writer.width!==exit.pc||
       (lineAt(proto,exit.pc)??0)<=(lineAt(proto,writer.pc)??0))continue;
    const start=origin.pc+origin.width, end=exit.pc+exit.width;
    const ranges=proto.locals.filter(l=>l.register===update.register&&l.startPc<end&&l.endPc>start);
    if(ranges.length!==1||ranges[0]!.name!==update.debugName||ranges[0]!.startPc!==start||
       ranges[0]!.startPc>writer.pc||ranges[0]!.endPc!==end)continue;
    statements[statements.length-2]={kind:'compound-assign',target:ident(previous.name),
      op:value.op as CompoundOperator,value:value.right};
    tail.node.name=previous.name;
  }
  // Stripped inputs lack a declaration range, but the last native
  // arithmetic instruction can still prove it writes the source operand
  // back to the very same physical slot, on a different return line.
  for(const source of bindings){
    const seed=source.declaration;
    if(source.captured||seed.kind!=='local'||seed.names.length!==1||!seed.definition||
       seed.definition.debugName||!laneCandidates.has(seed.definition.prototypeId))continue;
    const owner=seed.definition, proto=raw.prototypes[owner.prototypeId]!;
    const birth=nativeAt(owner.prototypeId,owner.pc);
    if(!birth?.defs.includes(owner.register))continue;
    for(const r of source.reads){
      const tail=r.statement, statements=r.scope.statements;
      if(tail.kind!=='return'||r.scope!==source.scope||statements.at(-1)!==tail||
         tail.values.length!==1)continue;
      const value=tail.values[0],site=tail.nativeReturn;
      if(value?.kind!=='binary'||value.left!==r.node||site?.prototypeId!==owner.prototypeId)continue;
      const ops=opcodes[value.op as CompoundOperator];
      if(!ops)continue;
      const at=normalized.prototypes[owner.prototypeId]?.instructions.find(i=>i.pc===site.pc);
      const exit=at&&nativeAt(owner.prototypeId,at.originalPc??at.pc);
      const write=exit&&proto.instructions[proto.instructions.indexOf(exit)-1];
      if(!write||exit?.opcode!==Opcode.RETURN||exit.b!==2||exit.a!==owner.register||
         write.a!==owner.register||write.b!==owner.register||birth.pc>=write.pc||!ops.includes(write.opcode)||
         write.pc+write.width!==exit.pc||(lineAt(proto,exit.pc)??0)<=(lineAt(proto,write.pc)??0))continue;
      statements.splice(-1,1,{kind:'compound-assign',target:ident(source.name),op:value.op as CompoundOperator,value:value.right},
        {...tail,values:[ident(source.name)]});
    }
  }
  return ast;
}
