import {block,ident,lit,type Block,type Expression,type Statement} from "../ast/Ast.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Op=readonly ["+"|"-"|"*",number];
type Value={base:number;ops:readonly Op[]};
type Cell=Value|{closure:number};
type Summary={writes:Op[];alloc:number[];returned:Value;child?:Node;prefix:Op[];tail:Op[];name:string;line:number};
type Node=Summary;
export type NumericCopy={length:number;callee:number;state:number;finish:DecodedInstruction;temps:Set<number>};
export type NativeNumericPlan={copies:Map<number,NumericCopy>;creations:Map<number,Node>};

const operation=new Map<Opcode,Op[0]>([[Opcode.ADDK,"+"],[Opcode.SUBK,"-"],[Opcode.MULK,"*"]]);
const math=(p:Prototype,op:DecodedInstruction):Op|undefined=>{
  const key=operation.get(op.opcode),value=p.constants[op.constantIndex??-1];
  return key!==undefined&&value?.kind==="number"&&Number.isFinite(value.value)?[key,value.value]:undefined;
};
const equal=(a:readonly Op[],b:readonly Op[])=>a.length===b.length&&a.every((op,i)=>op[0]===b[i]![0]&&Object.is(op[1],b[i]![1]));
const sameIds=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((n,i)=>n===b[i]);
const value=(x:Cell|undefined):Value|undefined=>x&&"ops" in x?x:undefined;
const literalNumber=(p:Prototype,i:DecodedInstruction)=>i.opcode===Opcode.LOADN||
  (i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)&&p.constants[i.constantIndex??-1]?.kind==="number";

/** Recover a chain of private zero-argument helpers sharing one numeric
 * lexical state. Compare every read version, arithmetic operation and
 * ordered native closure allocation, including bodies reached by calls.
 * No arithmetic is folded or reassociated, and no arbitrary callable,
 * callback, table operation or externally visible closure is introduced. */
export function nativeNumericPlan(module:BytecodeModule,proto:Prototype):NativeNumericPlan|undefined{
  if(proto.id!==module.mainProtoId||!proto.lineInfo||proto.instructions.length>4000||proto.feedback.length||
     !proto.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE))return;
  const raw=normalizationSource(proto),memo=new Map<number,Node|null>();
  // Require each input/raw instruction to name exactly the same definition;
  // synthetic factoring or bytecode cloning gets no certificate here.
  const mapped=new Map<number,DecodedInstruction>(),duplicates=new Set<number>();
  for(const q of proto.instructions){
    const pc=q.originalPc??q.pc;
    if(mapped.has(pc))duplicates.add(pc);
    else mapped.set(pc,q);
  }
  const nativeToNormalized=(q:DecodedInstruction)=>{
    const n=mapped.get(q.pc);
    return n&&!duplicates.has(q.pc)&&n.rawWord===q.rawWord&&n.aux===q.aux?n:undefined;
  };
  function summarize(p:Prototype|undefined):Node|undefined{
    if(!p||p.numParams||p.isVararg||p.numUpvalues!==1||!p.lineInfo||p.feedback.length||!p.debugName||
       !isValidIdentifier(p.debugName)||p.instructions.length>128||memo.size>=160)return;
    if(memo.has(p.id))return memo.get(p.id)??undefined;
    memo.set(p.id,null);
    const r=new Map<number,Cell>(),alloc:number[]=[],writes:Op[]=[];
    let first:number|undefined,initial:Op[]=[];
    for(let j=0;j<p.instructions.length;j++){
      const op=p.instructions[j]!,prev=r.get(op.a),input=r.get(op.b),arithmetic=math(p,op),inputValue=value(input),old=value(prev);
      if(op.jumpTarget!==undefined)return;
      if(op.opcode===Opcode.GETUPVAL&&op.b===0){r.set(op.a,{base:writes.length,ops:[]});continue;}
      if(op.opcode===Opcode.SETUPVAL&&op.b===0&&old?.base===writes.length&&old.ops.length===1){
        writes.push(old.ops[0]!);continue;
      }
      if(arithmetic&&inputValue){r.set(op.a,{base:inputValue.base,ops:[...inputValue.ops,arithmetic]});continue;}
      if(op.opcode===Opcode.MOVE&&input){r.set(op.a,input);continue;}
      if(op.opcode===Opcode.NEWCLOSURE){
        const follow=p.instructions[++j],id=p.childProtoIds[op.d];
        const child=id===undefined?undefined:summarize(module.prototypes[id]);
        if(!child||id===undefined||follow?.pc!==op.pc+op.width||
           follow.capture?.type!==CaptureType.UPVAL||follow.capture.source!==0)return;
        if(first===undefined){
          first=id;initial=writes.slice();
          if(lineAt(p,op.pc)!==child.line||child.line<=p.lineDefined)return;
        }
        alloc.push(id);r.set(op.a,{closure:id});continue;
      }
      if(op.opcode===Opcode.CALL&&op.b===1&&op.c===2&&prev&&"closure" in prev){
        const child=summarize(module.prototypes[prev.closure]);if(!child)return;
        r.set(op.a,{base:writes.length+child.returned.base,ops:child.returned.ops});
        writes.push(...child.writes);alloc.push(...child.alloc);
        if(writes.length>128||alloc.length>128)return;
        continue;
      }
      if(op.opcode===Opcode.RETURN&&op.b===2&&old?.base===writes.length&&j===p.instructions.length-1){
        const child=first===undefined?undefined:summarize(module.prototypes[first]);
        const tail=old.ops.slice(child?.returned.ops.length??0);
        if(first!==undefined&&(!child||initial.length>1||tail.length>4||
           !equal(writes,[...initial,...child.writes])||!sameIds(alloc,[first,...child.alloc])||
           !equal(old.ops,[...child.returned.ops,...tail])))return;
        if(!child&&(writes.length>1||old.ops.length>4))return;
        const n:Node={writes,alloc,returned:old,child,prefix:child?initial:writes,tail,name:p.debugName,line:p.lineDefined};
        memo.set(p.id,n);return n;
      }
      return;
    }
  }
  const p=raw,ops=p.instructions,jumps=new Set(ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
  function packet(start:number,root:number,callee:number,n:Node):NumericCopy|undefined{
    const r=new Map<number,Cell>(),alloc:number[]=[],writes:Op[]=[],temps=new Set<number>();
    const initial=ops[start];
    if(!initial||initial.opcode!==Opcode.NEWCLOSURE||p.childProtoIds[initial.d]!==n.alloc[0])return;
    for(let j=start;j<Math.min(start+96,ops.length);j++){
      const op=ops[j]!,insn=nativeToNormalized(op);
      if(!insn||op.jumpTarget!==undefined||jumps.has(op.pc))return;
      const prev=r.get(op.a),input=op.b===root?{base:writes.length,ops:[]}:r.get(op.b),x=value(input),arith=math(p,op);
      if(op.a!==root){
        if(op.a<=Math.max(root,callee))return;
        temps.add(op.a);
      }
      if(arith&&x){
        if(op.a===root){
          if(op.b!==root||!equal([...writes,arith],n.writes.slice(0,writes.length+1)))return;
          writes.push(arith);
        }else r.set(op.a,{base:x.base,ops:[...x.ops,arith]});
      }else if(op.a!==root&&op.opcode===Opcode.MOVE&&input)r.set(op.a,input);
      else if(op.a!==root&&op.opcode===Opcode.NEWCLOSURE){
        const follow=ops[++j],id=p.childProtoIds[op.d],child=id===undefined?undefined:summarize(module.prototypes[id]);
        if(!follow||!nativeToNormalized(follow)||jumps.has(follow.pc)||follow.capture?.type!==CaptureType.REF||
           follow.capture.source!==root||id===undefined||!child||lineAt(p,op.pc)!==child.line||
           n.alloc[alloc.length]!==id)return;
        alloc.push(id);r.set(op.a,{closure:id});
        continue;
      }else if(op.a!==root&&op.opcode===Opcode.CALL&&op.b===1&&op.c===2&&prev&&"closure" in prev){
        const child=summarize(module.prototypes[prev.closure]);if(!child)return;
        r.set(op.a,{base:writes.length+child.returned.base,ops:child.returned.ops});
        writes.push(...child.writes);alloc.push(...child.alloc);
        if(!sameIds(alloc,n.alloc.slice(0,alloc.length))||!equal(writes,n.writes.slice(0,writes.length)))return;
      }else return;
      const current=value(r.get(op.a));
      if(op.a!==root&&current?.base===writes.length&&sameIds(alloc,n.alloc)&&equal(writes,n.writes)&&
         equal(current.ops,n.returned.ops)){
        for(let k=start+1;k<=j;k++){
          const a=nativeToNormalized(ops[k-1]!),b=nativeToNormalized(ops[k]!);
          if(!a||!b||a.pc+a.width!==b.pc)return;
        }
        temps.delete(op.a);
        return {length:j-start+1,callee,state:root,finish:insn,temps};
      }
    }
  }
  let plan:NativeNumericPlan|undefined;
  for(const [j,op] of ops.entries()){
    const cap=ops[j+1]?.capture,child=module.prototypes[p.childProtoIds[op.d]??-1];
    if(op.opcode!==Opcode.NEWCLOSURE||cap?.type!==CaptureType.REF||cap.source===op.a||
       !child||p.id!==module.mainProtoId||child.lineDefined!==lineAt(p,op.pc))continue;
    const initial=ops[j-1],start=nativeToNormalized(op);
    if(!initial||initial.a!==cap.source||!literalNumber(p,initial)||!start||
       !nativeToNormalized(initial)||!nativeToNormalized(ops[j+1]!)||jumps.has(op.pc)||jumps.has(initial.pc)||jumps.has(ops[j+1]!.pc))continue;
    const root=cap.source,n=summarize(child);
    if(!n||n.alloc.length<3||!n.child||n.name===p.debugName||
       ops.slice(0,j).some(q=>q.capture?.type===CaptureType.REF&&q.capture.source===root))continue;
    const copies=new Map<number,NumericCopy>();
    let finished=false;
    for(let i=j+2;i<ops.length;i++){
      const q=ops[i]!;
      if(q.jumpTarget!==undefined||jumps.has(q.pc))break;
      if(q.opcode===Opcode.CLOSEUPVALS&&q.a<=root){finished=true;break;}
      if(q.opcode===Opcode.RETURN){finished=true;break;}
      if(q.defs.includes(root)||q.defs.includes(op.a)||q.opcode===Opcode.CALL&&q.a<=Math.max(root,op.a))break;
      if(q.opcode===Opcode.NEWCLOSURE&&ops[i+1]?.capture?.type===CaptureType.REF&&ops[i+1]!.capture?.source===root){
        const replay=packet(i,root,op.a,n),at=nativeToNormalized(q);
        if(!replay||!at)break;
        copies.set(at.pc,replay);i+=replay.length-1;continue;
      }
      if(q.capture?.source===root&&(q.capture.type===CaptureType.REF||q.capture.type===CaptureType.UPVAL))break;
    }
    if(!finished||!copies.size)continue;
    if(!plan)plan={copies:new Map(),creations:new Map()};
    if([...copies.keys()].some(pc=>plan!.copies.has(pc)))continue;
    plan.creations.set(start.pc,n);
    for(const [pc,copy] of copies)plan.copies.set(pc,copy);
  }
  return plan;
}

export function numericChainBody(n:Node,name:string):Block|undefined{
  const build=(node:Node):Block|undefined=>{
    if(node.name===name||node.child?.name===node.name)return;
    const statements:Statement[]=node.prefix.map(([op,k])=>({kind:"compound-assign",target:ident(name),op,value:lit(k)}));
    let returned:Expression=ident(name);
    if(node.child){
      const body=build(node.child);if(!body)return;
      statements.push({kind:"function-decl",local:true,name:node.child.name,params:[],isVararg:false,body,line:node.child.line});
      returned={kind:"call",callee:ident(node.child.name),args:[],open:false};
    }
    for(const [op,k] of node.tail)returned={kind:"binary",op,left:returned,right:lit(k)};
    statements.push({kind:"return",values:[returned]});
    return block(statements);
  };
  return build(n);
}
