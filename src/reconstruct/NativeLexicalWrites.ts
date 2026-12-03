import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type LocalDeclaration} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type LocalDebugInfo} from "../decode/Prototype.js";

/** An SSA renewal can look like a new local whose name happens to shadow
 * the previous one. Use assignment only when both writers belong to one
 * original debug lifetime with the same register and lexical spelling,
 * and the renewal consumes the value bound immediately before it. */
export function recoverNativeLexicalWrites(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.locals.length&&p.instructions.some(i=>i.opcode===Opcode.MOVE)))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(x=>globals.has(x)))return ast;
  const groups=new Map<Block,Map<LocalDeclaration,LexicalBinding>>();
  for(const b of bindings){
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||!d.definition?.debugName||
      d.definition.debugName!==b.name||d.slotDefinitions||d.syntheticValueSnapshot||b.captured||
      d.values[0]?.kind==="function-expr")continue;
    const existing=groups.get(b.scope)??new Map();
    existing.set(d,b);groups.set(b.scope,existing);
  }
  const lookups=new Map<number,Map<number,number>>();
  const info=(d:LocalDeclaration,initialize=false)=>{
    const def=d.definition!;
    const p=raw.prototypes[def.prototypeId],n=normal.prototypes[def.prototypeId];
    if(!p?.lineInfo||!n)return;
    let lookup=lookups.get(p.id);
    if(!lookup){lookup=new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc]));lookups.set(p.id,lookup);}
    const pc=lookup.get(def.pc), writer=pc===undefined?undefined:p.instructions.find(i=>i.pc===pc);
    if(!writer||!writer.defs.includes(def.register)||writer.opcode===Opcode.CAPTURE||
      !initialize&&(writer.opcode!==Opcode.MOVE||writer.b===writer.a))return;
    const boundary=initialize?writer.pc+writer.width:writer.pc;
    const candidates=p.locals.filter(l=>l.register===def.register&&l.startPc<=boundary&&l.endPc>boundary);
    const label=candidates.length===1?candidates[0]:undefined;
    if(!label||label.name!==def.debugName||initialize&&label.startPc!==boundary||
      !initialize&&!(label.startPc<writer.pc&&writer.pc+writer.width<=label.endPc)||
      (lineAt(p,writer.pc)??0)<=0)return;
    return {label,writer,p};
  };
  for(const [scope,roots] of groups){
    const visible=new Map<string,{label:LocalDebugInfo,owner:number,pc:number,binding:LexicalBinding}>();
    for(const [at,st] of scope.statements.entries()){
      if(st.kind==="function-decl"&&st.local){visible.delete(st.name);continue;}
      if(st.kind!=="local")continue;
      for(const name of st.names){
        const prior=visible.get(name);
        visible.delete(name);
        const b=roots.get(st);
        if(!b)continue;
        const base=info(st,true);
        if(base){
          visible.set(name,{label:base.label,owner:base.p.id,pc:base.writer.pc,binding:b});continue;
        }
        if(!prior||st.types?.some(Boolean)||st.debugDeclaration||
          !prior.binding.reads.some(r=>r.statement===st&&!r.declarationRoot))continue;
        const update=info(st);
        if(!update||update.p.id!==prior.owner||update.label!==prior.label||update.writer.pc<=prior.pc)continue;
        // There is no cell/capture observer of either separate AST binding.
        // The right hand side continues to resolve in the preceding scope.
        scope.statements[at]={kind:"assign",targets:[ident(name)],values:st.values};
        visible.set(name,{...prior,pc:update.writer.pc,binding:b});
      }
    }
  }
  return ast;
}
