import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type CallExpression,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction as Op} from "../decode/DecodedInstruction.js";

type F=Extract<Statement,{kind:"function-decl"}>;
const litString=(p:Prototype,op:Op)=>op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX?
  p.constants[op.constantIndex??-1]:undefined;

/** A retained scalar helper may lose the argument packet as the compiler
 * specializes its indexed read. Recover one lookup and one ordered concat
 * only when the fixed native exits, both operands and source lines agree. */
export function recoverNativeScalarLookupGuards(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false},entry=module.prototypes[module.mainProtoId],raw=entry&&normalizationSource(entry);
  const rows=ast.body.statements;
  if(!entry||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20_000||raw.maxStackSize>98||
      !rows.some(s=>s.kind==="function-decl"&&s.local&&s.params.length===2&&s.body.statements.length===2))return none;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug","require","_G"].some(g=>globals.has(g)))return none;
  const refs=new Map<object,LexicalBinding|null>(),declared=new Map<Statement,LexicalBinding[]>();
  const names=new Map<string,number>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const key=b.declaration as Statement,list=declared.get(key)??[];list.push(b);declared.set(key,list);
    for(const r of [...b.reads,...b.writes])refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  function test(e:Expression,stored:LexicalBinding){
    if(e.kind!=="if-expr"||e.branches.length||e.test.kind!=="identifier"||refs.get(e.test)!==stored||
       e.consequent.kind!=="binary"||e.consequent.op!==".."||e.alternate.kind!=="literal"||typeof e.alternate.value!=="string")return;
    const {left,right}=e.consequent;
    const reverse=right.kind==="identifier"&&refs.get(right)===stored;
    const user=reverse?right:left,constant=reverse?left:right;
    if(user.kind!=="identifier"||refs.get(user)!==stored||constant.kind!=="literal"||typeof constant.value!=="string")return;
    return {reverse,word:constant.value,missing:e.alternate.value};
  }
  type Shape=NonNullable<ReturnType<typeof test>>;
  const pos=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
  const originals=new Map(entry.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const targeting=new Map<number,number[]>();
  for(const op of raw.instructions)if(op.jumpTarget!==undefined){
    const from=targeting.get(op.jumpTarget)??[];from.push(op.pc);targeting.set(op.jumpTarget,from);
  }
  function protoOf(s:F){
    const loc=s.creationSite;
    if(loc?.ownerProtoId!==entry!.id)return;
    const i=pos.get(originals.get(loc.pc)??-1);
    if(i===undefined)return;
    const op=raw!.instructions[i]!,k=raw!.constants[op.d];
    const id=op.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    return id===undefined?undefined:module.prototypes[id];
  }
  function packet(p:Prototype,start:number,shape:Shape,helper:boolean){
    const a=p.instructions.slice(start,start+(helper?8:7));
    if(a.length!==(helper?8:7))return;
    const [load,split,x,y,cat,skip,miss,exit]=a as [Op,Op,Op,Op,Op,Op,Op,Op?];
    const [move,constant]=shape.reverse?[y,x]:[x,y];
    if(![Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN].includes(load.opcode)||
       load.a===load.b||split.opcode!==Opcode.JUMPIFNOT||split.a!==load.a||split.jumpTarget!==miss.pc||
       move.opcode!==Opcode.MOVE||move.b!==load.a||x.a+1!==y.a||
       cat.opcode!==Opcode.CONCAT||cat.b!==x.a||cat.c!==y.a||cat.a!==miss.a)return;
    const k=litString(p,constant),fallback=litString(p,miss);
    if(k?.kind!=="string"||k.value!==shape.word||fallback?.kind!=="string"||fallback.value!==shape.missing)return;
    if(helper){
      if(load.opcode!==Opcode.GETTABLE||load.b!==0||load.c!==1||skip.opcode!==Opcode.RETURN||skip.a!==cat.a||skip.b!==2||
         exit?.opcode!==Opcode.RETURN||exit.a!==cat.a||exit.b!==2)return;
    }else{
      const end=p.instructions[start+7];
      if(!end||skip.opcode!==Opcode.JUMP||skip.jumpTarget!==end.pc||
         a.slice(1).some(i=>targeting.get(i.pc)?.some(pc=>pc<load.pc||pc>=end.pc)))return;
    }
    const lines=a.slice(0,7).map(i=>lineAt(p,i.pc));
    if(lines.some(l=>!l))return;
    return {load,lines,result:cat.a,after:p.instructions[start+7]?.pc};
  }
  const helpers=rows.flatMap((s,n)=>{
    if(s.kind!=="function-decl"||!s.local||s.params.length!==2||s.isVararg||s.body.statements.length!==2||
       names.get(s.name)!==1)return [];
    const [l,r]=s.body.statements,proto=protoOf(s);
    if(l?.kind!=="local"||l.names.length!==1||l.values.length!==1||r?.kind!=="return"||r.values.length!==1||!proto)return [];
    const q=l.values[0]!,binding=declared.get(l)?.[0],owners=declared.get(s)??[];
    if(!binding||binding.captured||binding.writes.length||binding.reads.length!==2||q.kind!=="index"||
       q.table.kind!=="identifier"||q.key.kind!=="identifier"||
       !owners.some(b=>b.scope===ast.body&&!b.writes.length)||
       owners.find(b=>b.scope===s.body&&b.declarationIndex===0)!==refs.get(q.table)||
       owners.find(b=>b.scope===s.body&&b.declarationIndex===1)!==refs.get(q.key))return [];
    const shape=test(r.values[0]!,binding),p=normalizationSource(proto);
    if(!shape||!p.lineInfo||p.feedback.length||p.instructions.length!==8||p.numParams!==2||p.numUpvalues)return [];
    const seal=packet(p,0,shape,true);
    return seal?[{s,n,shape,seal}]:[];
  });
  if(!helpers.length)return none;
  const out:Statement[]=[];
  let changed=0;
  for(let i=0;i<rows.length;i++){
    const local=rows[i]!,sink=rows[i+1],binding=declared.get(local)?.[0];
    if(changed>=24||local.kind!=="local"||!local.definition||local.definition.prototypeId!==entry.id||local.names.length!==1||
       local.values.length!==1||!sink||!binding||binding.captured||binding.writes.length||binding.reads.length!==2||
       binding.reads.some(r=>r.statement!==sink)){out.push(local);continue;}
    const expr=local.values[0]!;
    let object:Expression,key:Expression;
    if(expr.kind==="property"){object=expr.object;key={kind:"literal",value:expr.name};}
    else if(expr.kind==="index"){object=expr.table;key=expr.key;}
    else{out.push(local);continue;}
    if(object.kind!=="identifier"||refs.get(object)?.captured!==false||key.kind!=="identifier"&&key.kind!=="literal"||
       key.kind==="identifier"&&refs.get(key)?.captured!==false){out.push(local);continue;}
    const at=pos.get(originals.get(local.definition.pc)??-1);
    if(at===undefined){out.push(local);continue;}
    const accept=(e:Expression)=>{
      const shape=test(e,binding);if(!shape)return;
      const seal=packet(raw,at,shape,false);
      if(!seal||seal.load.a!==local.definition!.register)return;
      if(key.kind==="identifier"?(seal.load.opcode!==Opcode.GETTABLE||(refs.get(key)===refs.get(object))!==(seal.load.b===seal.load.c)):
         key.kind!=="literal"?true:typeof key.value==="string"?
         seal.load.opcode!==Opcode.GETTABLEKS||raw.constants[seal.load.constantIndex??-1]?.kind!=="string"||
          (raw.constants[seal.load.constantIndex??-1] as {value:string}).value!==key.value:
         seal.load.opcode!==Opcode.GETTABLEN||seal.load.c+1!==key.value)return;
      const options=helpers.filter(h=>h.n<i&&h.shape.reverse===shape.reverse&&h.shape.word===shape.word&&h.shape.missing===shape.missing&&
        h.seal.lines.every((line,i)=>line===seal.lines[i]));
      if(options.length!==1)return;
      const expr:CallExpression={kind:"call",callee:ident(options[0]!.s.name),args:[object,key],open:false,nativeRestoredDecision:true};
      return {expr,after:seal.after};
    };
    if((sink.kind==="local"||sink.kind==="assign")&&sink.values.length===1&&
       (sink.kind==="local"?sink.names.length===1:sink.targets.length===1&&sink.targets[0]?.kind==="identifier")){
      const hit=accept(sink.values[0]!);
      if(hit){out.push({...sink,values:[hit.expr]});i++;changed++;continue;}
    }
    const v=sink.kind==="expression-stmt"?sink.expression:
      (sink.kind==="local"||sink.kind==="return")&&sink.values.length===1?sink.values[0]:undefined;
    if(v?.kind==="call"&&v.callee.kind==="identifier"&&v.evaluation?.ownerProtoId===entry.id){
      const callee=refs.get(v.callee),callPC=originals.get(v.evaluation.pc);
      if(callee&&!callee.writes.length&&!callee.captured&&callPC!==undefined){
        const plans=v.args.flatMap((e,k)=>{
          if(v.open&&k===v.args.length-1||v.args.slice(0,k).some(a=>a.kind!=="literal"&&
            (a.kind!=="identifier"||refs.get(a)?.captured!==false)))return [];
          const hit=accept(e);
          return hit?.after===callPC?[{k,...hit}]:[];
        });
        if(plans.length===1){
          const {k,expr}=plans[0]!,args=[...v.args];
          args[k]=k===args.length-1?{kind:"paren",expression:expr}:expr;
          const next:Expression={...v,args};
          if(sink.kind==="expression-stmt")out.push({...sink,expression:next});
          else if(sink.kind==="local"||sink.kind==="return")out.push({...sink,values:[next]});
          else {out.push(local);continue;}
          i++;changed++;continue;
        }
      }
    }
    out.push(local);
  }
  return changed?{ast:{...ast,body:{...ast.body,statements:out}},requiresOptimization2:true}:none;
}
