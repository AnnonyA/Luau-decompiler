import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,lit,type Chunk,type Expression} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {LuauConstant} from "../decode/Constant.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

const wraps=(p:Prototype, i:DecodedInstruction|undefined): boolean=>{
  if(i?.opcode!==Opcode.GETIMPORT)return false;
  const k=p.constants[i.constantIndex??-1];
  return k?.kind==="import"&&k.path.length===2&&k.path[0]==="coroutine"&&k.path[1]==="wrap";
};
const wrapping=(e:Expression|undefined):boolean =>
  e?.kind==="property"&&e.name==="wrap"&&e.object.kind==="identifier"&&e.object.name==="coroutine";

/** Re-form an inlined capture-free wrapper when the caller constructs the
 * exact same native child with the same ordered value captures. The helper
 * returns the original open result pack, rather than asserting one result. */
export function restoreNativeWrappedIteratorFactories(ast:Chunk, raw:BytecodeModule, layout:BytecodeModule):void {
  const p=raw.prototypes[raw.mainProtoId], n=layout.prototypes[raw.mainProtoId];
  if(!p||!n||raw.typesVersion<2||p.instructions.length>4096)return;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(!globals.has("coroutine")||globalWrites.has("coroutine")||
     ["debug","getfenv","setfenv"].some(x=>globals.has(x)))return;
  const references=new Set<Expression>(bindings.flatMap(b=>b.reads.map(r=>r.node)));
  const rawPositions=new Map(p.instructions.map((i,k)=>[i.pc,k]));
  const positions=new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const at=(pc:number|undefined)=>pc===undefined?undefined:rawPositions.get(positions.get(pc)??-1);
  const statements=ast.body.statements, factories=new Map<number,{at:number;name:string;arity:number}>();
  const ambiguous=new Set<number>();
  for(const [pos,s] of statements.entries()){
    if(s.kind!=="function-decl"||!s.local||s.isVararg||s.params.length<1||s.params.length>3||
       s.body.statements.length!==1||s.creationSite?.ownerProtoId!==p.id)continue;
    const ret=s.body.statements[0], expr=ret?.kind==="return"&&ret.values.length===1?ret.values[0]:undefined;
    if(expr?.kind!=="call"||!wrapping(expr.callee)||expr.callee.kind!=="property"||
       references.has(expr.callee.object)||expr.args.length!==1||expr.args[0]?.kind!=="function-expr")continue;
    const binding=bindings.filter(b=>b.name===s.name);
    if(binding.length!==1||binding[0]!.declaration!==s||binding[0]!.writes.length||binding[0]!.reads.length)continue;
    const j=at(s.creationSite.pc);
    const op:DecodedInstruction|undefined=j===undefined?undefined:p.instructions[j];
    const k:LuauConstant|undefined=p.constants[op?.constantIndex??-1];
    const factory:Prototype|undefined=k?.kind==="closure"?raw.prototypes[k.protoId]:undefined;
    if(op?.opcode!==Opcode.DUPCLOSURE||!factory||factory.numUpvalues||factory.numParams!==s.params.length||
       factory.isVararg||factory.instructions.length!==factory.numParams+4)continue;
    const [get,child]:DecodedInstruction[]=factory.instructions;
    const captures:DecodedInstruction[]=factory.instructions.slice(2,-2);
    const endCall=factory.instructions.at(-2), endReturn=factory.instructions.at(-1);
    if(!wraps(factory,get)||!get||get.a<factory.numParams||child?.opcode!==Opcode.NEWCLOSURE||child.a!==get.a+1||
       captures.some((c,i)=>c.capture?.type!==CaptureType.VAL||c.capture.source!==i)||
       endCall?.opcode!==Opcode.CALL||endCall.a!==get.a||endCall.b!==2||endCall.c!==0||
       endReturn?.opcode!==Opcode.RETURN||endReturn.a!==get.a||endReturn.b!==0)continue;
    const id=factory.childProtoIds[child.d];
    if(id===undefined||raw.prototypes[id]?.numUpvalues!==factory.numParams||
       expr.args[0].creationSite?.ownerProtoId!==factory.id)continue;
    const ownLayout=layout.prototypes[factory.id];
    const ownPc=expr.args[0].creationSite.pc;
    const ownSite=ownLayout?.instructions.find(i=>i.pc===ownPc);
    if(!ownSite||(ownSite.originalPc??ownSite.pc)!==child.pc)continue;
    if(factories.has(id))ambiguous.add(id);
    else factories.set(id,{at:pos,name:s.name,arity:factory.numParams});
  }
  const nativeResults=new Map(statements.flatMap(s=>s.kind==="local"&&s.names.length===1&&s.values.length===1&&
    s.values[0]?.kind==="call"&&s.values[0].evaluation?.ownerProtoId===p.id
    ? [[s,s.values[0].evaluation.pc] as const] : []));
  for(const [pos,s] of statements.entries()){
    if(s.kind!=="local"||s.values.length!==1)continue;
    const expr=s.values[0];
    if(expr?.kind!=="call"||expr.open||expr.inlineForIdentity||expr.preserveBoundary||
       expr.evaluation?.ownerProtoId!==p.id||!wrapping(expr.callee)||expr.callee.kind!=="property"||
       references.has(expr.callee.object)||expr.args.length!==1||expr.args[0]?.kind!=="function-expr")continue;
    const arg=expr.args[0], ci=at(arg.creationSite?.pc), ei=at(expr.evaluation.pc), gi=at(expr.evaluation.operandPcs[0]);
    if(ci===undefined||ei===undefined||gi===undefined||ci<=gi||ci-gi>4||arg.creationSite?.ownerProtoId!==p.id)continue;
    const get=p.instructions[gi], child=p.instructions[ci], invoke=p.instructions[ei];
    if(!get||!wraps(p,get)||child?.opcode!==Opcode.NEWCLOSURE||child.a!==get.a+1||invoke?.opcode!==Opcode.CALL||
       invoke.a!==get.a||invoke.b!==2||invoke.c<2)continue;
    const id=p.childProtoIds[child.d], f=id===undefined?undefined:factories.get(id);
    if(id===undefined||!f||ambiguous.has(id)||f.at>=pos||ei!==ci+1+f.arity||
       p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>get.pc&&i.jumpTarget<=invoke.pc))continue;
    const captured=p.instructions.slice(ci+1,ei), packet=p.instructions.slice(gi+1,ci);
    if(captured.some(i=>i.capture?.type!==CaptureType.VAL))continue;
    const args:Expression[]=[];
    if(packet.length===f.arity){
      if(new Set(packet.map(op=>op.a)).size!==packet.length||
         packet.some(op=>op.a===get.a||op.a===child.a))continue;
      for(const [i,op] of packet.entries()){
        const k=p.constants[op.constantIndex??-1];
        const value=op.opcode===Opcode.LOADN?op.d:
          (op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX)&&k?.kind==="number"?k.value:undefined;
        if(value===undefined||!Number.isFinite(value)||Object.is(value,-0)||
           op.a!==captured[i]?.capture?.source)break;
        args.push(lit(value));
      }
    } else if(!packet.length&&f.arity===1) {
      const decl=statements[pos-1];
      const slot=captured[0]!.capture!.source;
      if(decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1)continue;
      const def=decl.definition;
      if(def&&(def.prototypeId!==p.id||def.register!==slot))continue;
      // Stripped bytecode may have no named-local definition. In that case
      // use the exact prior value-producing call and its physical result slot.
      const prev=def?rawPositions.get(def.pc):at(nativeResults.get(decl));
      const producer=prev===undefined?undefined:p.instructions[prev];
      if(prev!==gi-1||producer?.opcode!==Opcode.CALL||producer.c!==2||producer.a!==slot)continue;
      const bind=bindings.filter(b=>b.declaration===decl&&b.name===decl.names[0]);
      if(bind.length!==1||bind[0]!.writes.length)continue;
      // The inlined worker is the sole reader and its creation was the exact
      // native VAL packet above. Move this same immutable read into the call.
      if(bind[0]!.reads.length!==1||bind[0]!.reads[0]!.scope!==arg.body)continue;
      args.push(ident(decl.names[0]!));
    }
    if(args.length!==f.arity)continue;
    s.values[0]={...expr,callee:ident(f.name),args,evaluation:undefined};
  }
}
