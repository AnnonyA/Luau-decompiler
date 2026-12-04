import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,lit,type Chunk,type FunctionDeclaration,type FunctionExpression,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {LuauConstant} from "../decode/Constant.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

function number(p:Prototype,i:DecodedInstruction|undefined):number|undefined {
  if(i?.opcode===Opcode.LOADN)return i.d;
  if(i?.opcode!==Opcode.LOADK&&i?.opcode!==Opcode.LOADKX)return;
  const k=p.constants[i.constantIndex??-1];
  if(k?.kind==="number"&&Number.isFinite(k.value))return k.value;
}
type Fn=FunctionDeclaration|FunctionExpression;

/** Re-form a pure iterator factory inlined into a private REF cell and
 * one scalar VAL argument. Both sites must instantiate the same native
 * child and close that exact cell before it can be used by the iterator. */
export function restoreNativeRefValIteratorFactory(ast:Chunk,raw:BytecodeModule,normal:BytecodeModule):void {
  const parent=raw.prototypes[raw.mainProtoId], layout=normal.prototypes[raw.mainProtoId];
  if(!parent||!layout||parent.instructions.length>4096)return;
  const stmts=ast.body.statements;
  if(!stmts.some(s=>s.kind==="generic-for"&&s.iterators.length===1&&s.iterators[0]?.kind==="function-expr"))return;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug"].some(n=>globals.has(n)))return;
  const rawIndex=new Map(parent.instructions.map((i,index)=>[i.pc,index]));
  const normalized=new Map(layout.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const incoming=parent.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]);
  const factories=new Map<number,{name:string; seed:number; index:number}[]>();
  const site=(fn:Fn)=>{
    if(fn.creationSite?.ownerProtoId!==parent.id)return;
    const pc=normalized.get(fn.creationSite.pc);
    return pc===undefined?undefined:rawIndex.get(pc);
  };
  for(const [position,s] of stmts.entries()){
    if(s.kind!=="function-decl"||!s.local||s.params.length!==1||s.isVararg||s.body.statements.length!==2)continue;
    const [decl,ret]=s.body.statements;
    const child=ret?.kind==="return"&&ret.values.length===1?ret.values[0]:undefined;
    if(decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1||child?.kind!=="function-expr")continue;
    const at=site(s);
    const make:DecodedInstruction|undefined=at===undefined?undefined:parent.instructions[at];
    const template:LuauConstant|undefined=parent.constants[make?.constantIndex??-1];
    if(make?.opcode!==Opcode.DUPCLOSURE||template?.kind!=="closure")continue;
    const proto:Prototype|undefined=raw.prototypes[template.protoId];
    if(!proto||proto.numParams!==1||proto.isVararg||proto.numUpvalues!==0||proto.instructions.length!==6)continue;
    const [seed,create,cell,arg,close,returns]:DecodedInstruction[]=proto.instructions;
    const value=number(proto,seed), id=create?.opcode===Opcode.NEWCLOSURE?proto.childProtoIds[create.d]:undefined;
    if(value===undefined||id===undefined||raw.prototypes[id]?.numUpvalues!==2||!seed||seed.a===0||
        create!.a===seed.a||create!.a===0||cell?.capture?.type!==CaptureType.REF||cell.capture.source!==seed.a||
        arg?.capture?.type!==CaptureType.VAL||arg.capture.source!==0||
        close?.opcode!==Opcode.CLOSEUPVALS||close.a!==seed.a||returns?.opcode!==Opcode.RETURN||
        returns.a!==create!.a||returns.b!==2||child.creationSite?.ownerProtoId!==proto.id)continue;
    const nested=normal.prototypes[proto.id]?.instructions.find(i=>i.pc===child.creationSite!.pc);
    const init=decl.values[0], definition=decl.definition;
    if(!nested||(nested.originalPc??nested.pc)!==create!.pc||init?.kind!=="literal"||!Object.is(init.value,value)||
        !definition||definition.prototypeId!==proto.id||definition.pc!==seed.pc||definition.register!==seed.a)continue;
    const owned=bindings.filter(b=>b.name===s.name);
    if(owned.length!==1||owned[0]?.declaration!==s||owned[0].scope!==ast.body||owned[0].writes.length||owned[0].reads.length)continue;
    const f={name:s.name,seed:value,index:position};
    const group=factories.get(id);
    if(group)group.push(f);else factories.set(id,[f]);
  }
  if(!factories.size)return;
  const remove=new Set<Statement>();
  for(let i=1;i<stmts.length;i++){
    const local=stmts[i-1], loop=stmts[i];
    if(local?.kind!=="local"||local.names.length!==1||local.values.length!==1||loop?.kind!=="generic-for"||
        loop.iterators.length!==1||loop.iterators[0]?.kind!=="function-expr")continue;
    const fn=loop.iterators[0], at=site(fn);
    if(at===undefined||at<2)continue;
    const [seed,arg,create,cell,val,nilState,nilControl,close,prep]=parent.instructions.slice(at-2,at+7);
    const id=create?.opcode===Opcode.NEWCLOSURE?parent.childProtoIds[create.d]:undefined;
    const a=number(parent,arg), n=number(parent,seed);
    if(id===undefined||a===undefined||n===undefined||!seed||!arg||!create||seed.a===arg.a||
        seed.a<=create.a+2||arg.a<=create.a+2||cell?.capture?.type!==CaptureType.REF||cell.capture.source!==seed.a||
        val?.capture?.type!==CaptureType.VAL||val.capture.source!==arg.a||
        nilState?.opcode!==Opcode.LOADNIL||nilState.a!==create.a+1||
        nilControl?.opcode!==Opcode.LOADNIL||nilControl.a!==create.a+2||
        close?.opcode!==Opcode.CLOSEUPVALS||close.a!==seed.a||
        prep?.opcode!==Opcode.FORGPREP||prep.a!==create.a||
        incoming.some(pc=>pc>seed.pc&&pc<=prep.pc))continue;
    const step=prep.jumpTarget===undefined?undefined:parent.instructions[rawIndex.get(prep.jumpTarget)??-1];
    if(step?.opcode!==Opcode.FORGLOOP||step.a!==create.a||
        parent.instructions.slice(0,at-2).some(op=>op.capture?.type===CaptureType.REF&&op.capture.source>=seed.a)||
        parent.instructions.some(op=>op.pc>prep.pc&&op.jumpTarget!==undefined&&op.jumpTarget<=seed.pc))continue;
    const group=factories.get(id)?.filter(f=>f.index<i-1&&Object.is(f.seed,n));
    if(group?.length!==1)continue;
    const def=local.definition, init=local.values[0];
    if(def?.prototypeId!==parent.id||def.pc!==seed.pc||def.register!==seed.a||
        init?.kind!=="literal"||!Object.is(init.value,n))continue;
    const binding=bindings.find(b=>b.declaration===local);
    if(!binding?.captured||binding.scope!==ast.body)continue;
    const inside=new Set<object>(), pending:unknown[]=[fn.body];
    while(pending.length&&inside.size<10000){
      const o=pending.pop();
      if(!o||typeof o!=="object"||inside.has(o))continue;
      inside.add(o);for(const v of Object.values(o))pending.push(v);
    }
    if(pending.length||![...binding.reads,...binding.writes].every(r=>inside.has(r.node)))continue;
    loop.iterators=[{kind:"call",callee:ident(group[0]!.name),args:[lit(a)],open:false,inlineForIdentity:true}];
    remove.add(local);
  }
  if(remove.size)ast.body.statements=stmts.filter(s=>!remove.has(s));
}
