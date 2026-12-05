import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type BinaryOperator,type Chunk,type Expression,type FunctionExpression,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

type Scalar=number|string|null;
type Atom={local:LexicalBinding; value?:Scalar; pc:number};
function scalar(p:Prototype,i:DecodedInstruction):Scalar|undefined {
  if(i.opcode===Opcode.LOADNIL)return null;
  if(i.opcode===Opcode.LOADN)return i.d;
  if(i.opcode!==Opcode.LOADK&&i.opcode!==Opcode.LOADKX)return;
  return constantScalar(p,i);
}
function constantScalar(p:Prototype,i:DecodedInstruction):Scalar|undefined {
  const n=p.constants[i.constantIndex??-1];
  if(n?.kind==="string")return n.value;
  if(n?.kind==="number"&&Number.isFinite(n.value))return n.value;
}
function tag(value:Scalar):number {
  return value===null?15:typeof value==="number"?2:3;
}
const binaryOps=new Map<Opcode,BinaryOperator>([
  [Opcode.ADD,"+"],[Opcode.SUB,"-"],[Opcode.MUL,"*"],[Opcode.DIV,"/"],[Opcode.CONCAT,".."],
  [Opcode.ADDK,"+"],[Opcode.SUBK,"-"],[Opcode.MULK,"*"],[Opcode.DIVK,"/"],
]);
const immediate=new Set([Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK]);

/** Narrow proof for folded captured scalars in a single returned native
 * operation. Match both the raw operand packet and exact immutable root
 * declarations; leave all other operations, hidden slots and names alone. */
export function restoreNativeFoldedScalarLeaves(ast:Chunk,raw:BytecodeModule,normal:BytecodeModule):void {
  const main=raw.prototypes[raw.mainProtoId], layout=normal.prototypes[raw.mainProtoId];
  if (!main?.locals.length||!layout||raw.typesVersion<2) return;
  const small=new Set(raw.prototypes.filter(p=>!p.numParams&&!p.isVararg&&p.numUpvalues>0&&
    p.upvalueNames.length===p.numUpvalues&&p.instructions.length>=3&&p.instructions.length<=7&&
    p.instructions.some(i=>i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADN||i.opcode===Opcode.LOADNIL||immediate.has(i.opcode)))
    .map(p=>p.id));
  if (!small.size) return;
  const roots=ast.body.statements, positions=new Map(roots.map((s,i)=>[s,i]));
  const ops=new Map(main.instructions.map(i=>[i.pc,i])), norm=new Map(layout.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const rootTargets=main.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]);
  const {bindings}=analyzeBindings(ast.body);
  const byName=new Map<string,LexicalBinding|null>(), references=new Map<object,LexicalBinding>();
  for(const b of bindings) {
    if(byName.has(b.name)) byName.set(b.name,null); else byName.set(b.name,b);
    for(const r of b.reads) references.set(r.node,b);
  }
  const apply=(fn:FunctionExpression,pos:number)=>{
    if(fn.creationSite?.ownerProtoId!==main.id||fn.body.statements.length!==1)return;
    const ret=fn.body.statements[0];
    if(ret?.kind!=="return"||ret.values.length!==1||!ret.nativeReturn)return;
    const pc=norm.get(fn.creationSite.pc), site=pc===undefined?undefined:ops.get(pc);
    if(site?.opcode!==Opcode.DUPCLOSURE)return;
    const template=main.constants[site.constantIndex??-1];
    if(template?.kind!=="closure"||!small.has(template.protoId))return;
    const child=raw.prototypes[template.protoId]!;
    if(ret.nativeReturn.prototypeId!==child.id)return;
    const tags=nativeUpvalueTypes(child,raw.typesVersion);
    if(!tags||tags.length!==child.numUpvalues)return;
    const slotAtoms=new Map<number,Atom>(), folded:Atom[]=[];
    for(const [slot,name] of child.upvalueNames.entries()){
      const b=byName.get(name), cap=ops.get(site.pc+site.width+slot);
      if(!b||b.scope!==ast.body||b.writes.length||b.declaration.kind!=="local"||
          b.declarationIndex===undefined||cap?.capture?.type!==CaptureType.VAL)return;
      const created=positions.get(b.declaration);
      if(created===undefined||created>=pos)return;
      const scopes=main.locals.filter(l=>l.name===name&&l.register===cap.capture?.source&&
        l.startPc<=site.pc&&site.pc<l.endPc);
      if(scopes.length!==1)return;
      const referenced=child.instructions.some(i=>(i.opcode===Opcode.GETUPVAL||i.opcode===Opcode.SETUPVAL)&&i.b===slot);
      if(referenced){slotAtoms.set(slot,{local:b,pc:-1});continue;}
      const k=b.declarationIndex, decl=b.declaration, init=decl.values[k], def=decl.slotDefinitions?.[k]??decl.definition;
      if(init?.kind!=="literal"||init.value===undefined||typeof init.value==="boolean"||typeof init.value==="bigint"||
          tag(init.value)!==tags[slot]||def?.debugName!==name||def.prototypeId!==main.id||def.register!==cap.capture.source)return;
      const writer=ops.get(def.pc), scope=scopes[0]!;
      if(!writer||writer.a!==cap.capture.source||!Object.is(scalar(main,writer),init.value)||
          writer.pc+writer.width>scope.startPc||scope.startPc-writer.pc>18)return;
      for(let at=writer.pc+writer.width;at<scope.startPc;){
        const step=ops.get(at);
        if(!step||(scalar(main,step)===undefined&&step.opcode!==Opcode.NEWTABLE)||
            step.defs.includes(writer.a)||!main.locals.some(l=>l.register===step.a&&l.startPc===scope.startPc))return;
        at+=step.width;
      }
      if(rootTargets.some(target=>target>writer.pc&&target<=scope.startPc)||
          main.instructions.some(i=>i.pc>=scope.startPc&&i.pc<scope.endPc&&
            (i.defs.includes(writer.a)||i.capture?.type===CaptureType.REF&&i.capture.source===writer.a)))return;
      folded.push({local:b,value:init.value,pc:-1});
    }
    if(!folded.length)return;
    const known=(value:Scalar|undefined,pc:number):Atom|undefined=>{
      if(value===undefined)return;
      const matches=folded.filter(a=>Object.is(a.value,value));
      return matches.length===1?{...matches[0]!,pc}:undefined;
    };
    const registers=new Map<number,Atom>(), source=child.instructions;
    let at=0;
    for(;at<3;at++){
      const i=source[at];
      if(!i)break;
      const shared=i.opcode===Opcode.GETUPVAL?slotAtoms.get(i.b):undefined;
      const value=shared?{...shared,pc:i.pc}:known(scalar(child,i),i.pc);
      if(!value||registers.has(i.a))break;
      registers.set(i.a,value);
    }
    const operation=source[at], finish=source.at(-1), value=ret.values[0];
    if(!operation||finish?.opcode!==Opcode.RETURN||finish.b!==2||!value||
        ret.nativeReturn.pc!==finish.pc||ret.nativeReturn.register!==finish.a)return;
    const matches=(e:Expression, a:Atom)=>{
      const n=e.kind==="paren"?e.expression:e;
      return n.kind==="identifier"&&references.get(n)===a.local ||
        n.kind==="literal"&&a.value!==undefined&&Object.is(n.value,a.value);
    };
    if((operation.opcode===Opcode.JUMPIFLT||operation.opcode===Opcode.JUMPIFLE)&&
        value.kind==="binary"&&registers.size===2&&source.length===at+4){
      const [no,yes]=source.slice(at+1,at+3);
      const lt=operation.opcode===Opcode.JUMPIFLT, op=lt?"<":"<=", reverse=lt?">":">=";
      const lhs=registers.get(operation.a),rhs=registers.get(operation.aux??-1);
      if(!lhs||!rhs||lhs===rhs||no?.opcode!==Opcode.LOADB||yes?.opcode!==Opcode.LOADB||
          no.a!==finish.a||yes.a!==finish.a||no.b!==0||yes.b!==1||
          no.jumpTarget!==finish.pc||operation.jumpTarget!==yes.pc)return;
      if(!(value.op===op&&matches(value.left,lhs)&&matches(value.right,rhs)||
           value.op===reverse&&matches(value.left,rhs)&&matches(value.right,lhs)))return;
      const swap=rhs.pc<lhs.pc;
      ret.values=[{kind:"binary",op:swap?reverse:op,left:ident((swap?rhs:lhs).local.name),right:ident((swap?lhs:rhs).local.name)}];
      return;
    }
    if(source.length!==at+2||operation.a!==finish.a)return;
    const opcode=binaryOps.get(operation.opcode);
    if(opcode&&value.kind==="binary"&&value.op===opcode&&(registers.size===(immediate.has(operation.opcode)?1:2))){
      const lhs=registers.get(operation.b),rhs=immediate.has(operation.opcode)?known(constantScalar(child,operation),operation.pc):registers.get(operation.c);
      if(!lhs||!rhs||!matches(value.left,lhs)||!matches(value.right,rhs))return;
      ret.values=[{...value,left:ident(lhs.local.name),right:ident(rhs.local.name)}];
      return;
    }
    if(operation.opcode===Opcode.GETTABLEKS&&value.kind==="property"&&registers.size===1){
      const target=registers.get(operation.b), key=child.constants[operation.constantIndex??-1];
      if(target&&matches(value.object,target)&&key?.kind==="string"&&key.value===value.name)
        ret.values=[{...value,object:ident(target.local.name)}];
    }
  };
  for(const [pos,stmt] of roots.entries()){
    const pending:unknown[]=[stmt];let budget=1400;
    while(pending.length&&budget-->0){
      const node=pending.pop();
      if(!node||typeof node!=="object")continue;
      const v=node as Statement|Expression;
      if(v.kind==="function-expr"){ apply(v,pos);continue; }
      if(v.kind==="function-decl")continue;
      for(const x of Object.values(node))pending.push(x);
    }
  }
}
