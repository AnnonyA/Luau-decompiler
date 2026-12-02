import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type Call=Extract<Expression,{kind:"call"}>;
type Local=Extract<Statement,{kind:"local"}>;
const pack=(v:Expression)=>v.kind==="call"||v.kind==="method-call"||v.kind==="vararg";
const scalar=(v:Expression):Expression=>pack(v)?{kind:"paren",expression:v}:v;
const allowed=new Set(["identifier","literal","property","index","call","method-call","paren","unary","binary","table"]);

function direct(row:Statement):Call|undefined{
  const e=row.kind==="expression-stmt"?row.expression:((row.kind==="local"||row.kind==="return"||
   row.kind==="assign"&&row.targets.every(a=>a.kind==="identifier"))&&row.values.length===1?row.values[0]:undefined);
  return e?.kind==="call"?e:undefined;
}

/** Reassemble a native call's original setup order after other passes
 * expose all scalar operands. A raw argument slot must have precisely
 * the proposed producer (or its single final MOVE). Closure captures,
 * dynamic getters and partial argument motion keep their original order. */
export function recoverNativeOrderedCallPackets(ast:Chunk,module:BytecodeModule):Chunk{
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug","_G"].some(g=>globals.has(g)))return ast;
  const declarations=new Map<Statement,LexicalBinding>(),byRead=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)declarations.set(b.declaration,b);
    for(const u of b.reads)byRead.set(u.node,byRead.has(u.node)&&byRead.get(u.node)!==b?null:b);
  }
  function layout(p:Prototype){
    const raw=normalizationSource(p);
    if(!raw.lineInfo||raw.feedback.length||raw.instructions.length>30_000||raw.maxStackSize>164)return;
    const ix=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const original=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const entry=new Map<number,number[]>();
    for(const op of raw.instructions)if(op.jumpTarget!==undefined&&!isFastCall(op.opcode)){
      const hits=entry.get(op.jumpTarget)??[];hits.push(op.pc);entry.set(op.jumpTarget,hits);
    }
    return {raw,entry,where:(pc?:number)=>pc===undefined?undefined:ix.get(original.get(pc)??pc)};
  }
  const layouts=new Map<number,ReturnType<typeof layout>>();
  function model(id:number){
    if(!layouts.has(id)){const p=module.prototypes[id];layouts.set(id,p?layout(p):undefined);}
    return layouts.get(id);
  }
  function origin(s:Local,id:number){
    const e=s.values[0]!;
    if(s.definition?.prototypeId===id&&!s.definition.debugName&&
       !("refCopy" in s.definition)&&!("preserveRefSnapshot" in s.definition))return {pc:s.definition.pc,reg:s.definition.register};
    if(e.kind==="table"&&e.allocationSite?.ownerProtoId===id)
      return {pc:e.allocationSite.pc,reg:e.allocationSite.register};
    if((e.kind==="call"||e.kind==="method-call")&&e.evaluation?.ownerProtoId===id)
      return {pc:e.evaluation.pc,reg:undefined};
  }
  let work=0;
  const body=rewriteBlocks(ast.body,b=>{
    const rows:Statement[]=[];
    let changed=false;
    for(const row of b.statements){
      const e=direct(row),ev=e?.evaluation;
      if(work>=55||!e||!ev||e.args.length<1||e.args.length>12||row.kind==="local"&&row.names.length>1){
        rows.push(row);continue;
      }
      const p=model(ev.ownerProtoId),call=p?.where(ev.pc);
      if(!p||call===undefined){rows.push(row);continue;}
      const ops=p.raw.instructions,actual=ops[call]!;
      if(actual.opcode!==Opcode.CALL){rows.push(row);continue;}
      const finalValue=e.args.at(-1)!,tail=ops[call-1],outerExit=ops[call+1];
      const openTail=e.open&&actual.b===0&&pack(finalValue)&&tail&&tail.a===actual.a+e.args.length&&
        (tail.opcode===Opcode.CALL&&tail.c===0||tail.opcode===Opcode.GETVARARGS&&tail.b===0);
      const openResult=row.kind==="return"&&e.nativeOpenResults&&outerExit?.opcode===Opcode.RETURN&&
        outerExit.b===0&&outerExit.a===actual.a;
      if(!(openTail||!e.open&&actual.b===e.args.length+1)||actual.c===0&&!openResult){rows.push(row);continue;}
      const values=[e.callee,...e.args],replaced=new Map<number,Expression>(),kept:Array<{ordinal:number;pc:number}>=[];let next=values.length;
      for(let i=rows.length-1;i>=0&&rows.length-i<=9;i--){
        const declared=rows[i]!,b=declarations.get(declared);
        if(declared.kind!=="local"||declared.names.length!==1||declared.values.length!==1||declared.types?.some(Boolean)||
           declared.debugDeclaration||declared.definition?.debugName||!allowed.has(declared.values[0]!.kind)||
           !b||b.captured||b.writes.length||b.reads.length!==1||b.reads[0]!.statement!==row)break;
        const ordinal=values.indexOf(b.reads[0]!.node);
        if(ordinal<0||ordinal>=next||openTail&&ordinal===values.length-1)break;
        const claim=ev.operandPcs[ordinal];
        let made=origin(declared,ev.ownerProtoId);
        const source=declared.values[0]!;
        // A renderer-inserted callee snapshot may lack its own declaration
        // PC. The call's original first operand proves the same one-step
        // global observation, but not a more complex dynamic expression.
        if(!made&&ordinal===0&&claim!==undefined&&claim!==null&&source.kind==="identifier"&&!byRead.has(source)){
          const index=p.where(claim),op=index===undefined?undefined:ops[index];
          const k=op&&p.raw.constants[op.constantIndex??-1];
          if(op&&(op.opcode===Opcode.GETIMPORT&&k?.kind==="import"&&k.path.length===1&&k.path[0]===source.name||
             op.opcode===Opcode.GETGLOBAL&&k?.kind==="string"&&k.value===source.name))made={pc:claim,reg:op.a};
        }
        const at=made&&p.where(made.pc);
        if(!made||at===undefined||at>=call||call-at>54)break;
        const producer=ops[at]!,reg=made.reg??producer.a,target=actual.a+ordinal;
        if(!producer.defs.includes(reg))break;
        let last=call-1;
        while(last>=at&&!ops[last]!.defs.includes(target))last--;
        if(last<at)break;
        if(last===at){
          if(reg!==target)break;
        }else{
          if(reg===target||ops[last]!.opcode!==Opcode.MOVE||ops[last]!.b!==reg||
             ops.slice(at+1,last).some(op=>op.defs.includes(reg)))break;
        }
        const witnessed=claim===undefined||claim===null?undefined:p.where(claim);
        if(witnessed!==undefined&&witnessed!==at&&witnessed!==last)break;
        if(ordinal===0&&declared.values[0]!.kind!=="identifier"&&declared.values[0]!.kind!=="property")break;
        replaced.set(ordinal,declared.values[0]!);kept.push({ordinal,pc:at});next=ordinal;
      }
      if(replaced.size<2){rows.push(row);continue;}
      kept.reverse();
      const first=kept[0]!.pc,start=ops[first]!.pc,max=kept.at(-1)!.ordinal;
      if(kept.some((v,i)=>i>0&&v.pc<=kept[i-1]!.pc)||
         ops.slice(first,call+1).some(op=>
          op.opcode===Opcode.CALL&&(op.b===0||op.c===0)&&
            !(openTail&&op===tail||op===actual&&(openTail||openResult))||
          op.opcode===Opcode.GETVARARGS&&op.b===0&&!(openTail&&op===tail)||
          !isFastCall(op.opcode)&&op.jumpTarget!==undefined||
          op.pc!==start&&p.entry.get(op.pc)?.some(from=>from<start||from>=actual.pc))||
         values.slice(0,max).some((arg,e)=>{
           if(replaced.has(e)||arg.kind==="literal")return false;
           const owner=arg.kind==="identifier"?byRead.get(arg):undefined;
           return !owner||owner.captured||owner.writes.length!==0;
         })){rows.push(row);continue;}
      const callee=replaced.get(0)??e.callee;
      const args=e.args.map((a,i)=>{
        const supplied=replaced.get(i+1);
        return !supplied?a:i===e.args.length-1?scalar(supplied):supplied;
      });
      const rebuilt:Call={...e,callee,args};
      rows.length-=replaced.size;
      if(row.kind==="expression-stmt")rows.push({...row,expression:rebuilt});
      else if(row.kind==="local"||row.kind==="return"||row.kind==="assign")rows.push({...row,values:[rebuilt]});
      else throw Error("unexpected native ordered call sink");
      work++;changed=true;
    }
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
