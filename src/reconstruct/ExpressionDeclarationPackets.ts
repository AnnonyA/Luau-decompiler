import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Expression,LocalDeclaration} from "../ast/Ast.js";
import {forEachIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

const rawOperators=new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,
  Opcode.GETUPVAL,Opcode.ADD,Opcode.ADDK,Opcode.SUB,Opcode.SUBK,Opcode.MUL,Opcode.MULK,Opcode.DIV,Opcode.DIVK,
  Opcode.IDIV,Opcode.IDIVK,Opcode.MOD,Opcode.MODK,Opcode.POW,Opcode.POWK,Opcode.NOT,Opcode.MINUS,Opcode.LENGTH]);
const astOperators=new Set(["+","-","*","/","//","%","^"]);
const call=(v:Expression):v is Extract<Expression,{kind:"call"}>=>v.kind==="call"&&!v.open&&
  !!v.evaluation&&v.callee.kind==="identifier"&&v.args.every(arg=>arg.kind==="identifier"||arg.kind==="literal");
function scalar(e:Expression,depth=0):boolean{
  if(depth>16)return false;
  if(e.kind==="literal")return typeof e.value!=="bigint";
  if(e.kind==="identifier")return true;
  if(e.kind==="paren")return scalar(e.expression,depth+1);
  if(e.kind==="unary")return scalar(e.argument,depth+1);
  return e.kind==="binary"&&astOperators.has(e.op)&&scalar(e.left,depth+1)&&scalar(e.right,depth+1);
}

type Witness={p:Prototype;line:number;begin:number;end:number;at:number};
/** Recover same-line g1 parallel declarations only with a contiguous
 * native scalar evaluation packet and increasing destination slots. A
 * call packet additionally requires each nonterminal result's scratch
 * and immediate MOVE into that exact destination (last CALL is direct). */
export function recoverDeclarationPackets(ast:Chunk,mod:BytecodeModule,reconstruction:BytecodeModule):Chunk{
  if(!mod.prototypes.some(p=>p.lineInfo&&!p.locals.length))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const useful=new Set(bindings.filter(b=>b.declaration.kind==="local"&&(b.captured||b.writes.length||b.reads.length>=2)).map(b=>b.declaration));
  const cache=new Map<number,Map<number,Witness>>();
  const normal=new Map<number,Map<number,number>>();
  function sourcePc(id:number,pc:number){
    if(!normal.has(id))normal.set(id,new Map(reconstruction.prototypes[id]?.instructions.map(i=>[i.pc,i.originalPc??i.pc])));
    return normal.get(id)?.get(pc);
  }
  function witnesses(p:Prototype){
    const memo=cache.get(p.id);if(memo)return memo;
    const exact=new Map<number,Witness>();cache.set(p.id,exact);
    if(!p.lineInfo||p.locals.length)return exact;
    const visits=new Map<number,number>(),op=p.instructions;
    for(const i of op){const line=lineAt(p,i.pc);if(line!==undefined)visits.set(line,(visits.get(line)??0)+1);}
    const targets=new Set(op.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    for(let begin=0;begin<op.length;){
      const line=lineAt(p,op[begin]!.pc);let end=begin+1;
      while(end<op.length&&lineAt(p,op[end]!.pc)===line)end++;
      if(line!==undefined&&end-begin>=2&&end-begin<=128&&visits.get(line)===end-begin&&
         op.slice(begin,end).every((i,k)=>i.jumpTarget===undefined&&!((k>0)&&targets.has(i.pc))&&
          (rawOperators.has(i.opcode)||i.opcode===Opcode.CALL||i.opcode===Opcode.GETGLOBAL||
            i.opcode===Opcode.GETIMPORT||begin===0&&k===0&&i.opcode===Opcode.PREPVARARGS))){
        for(let j=begin;j<end;j++)exact.set(op[j]!.pc,{p,line,begin,end,at:j});
      }
      begin=end;
    }
    return exact;
  }
  const point=(s:LocalDeclaration)=>{
    if(!s.definition||s.definition.debugName||s.debugDeclaration||s.names.length!==1||s.values.length!==1||
       !useful.has(s)||!scalar(s.values[0]!)&&!call(s.values[0]!))return;
    const p=mod.prototypes[s.definition.prototypeId],m=p&&witnesses(p).get(s.definition.pc);
    return m&&m.p.instructions[m.at]!.a===s.definition.register?m:undefined;
  };
  const body=rewriteBlocks(ast.body,b=>{
    const output:typeof b.statements=[];let changed=false;
    for(let i=0;i<b.statements.length;i++){
      const first=b.statements[i]!,a=first.kind==="local"?point(first):undefined;
      if(!a||first.kind!=="local"){output.push(first);continue;}
      const group=[first],pos=[a.at],base=first.definition!.register;
      for(let j=i+1;j<b.statements.length;j++){
        const next=b.statements[j]!;
        if(next.kind!=="local")break;
        const w=point(next);
        if(!w||w.p!==a.p||w.line!==a.line||w.at<=pos.at(-1)!||next.definition!.register!==base+group.length)break;
        group.push(next);pos.push(w.at);
      }
      const names=group.flatMap(s=>s.names),values=group.flatMap(s=>s.values),owned=new Set(names);
      const literalPacket=values.every(v=>v.kind==="literal");
      if(group.length<2||pos.at(-1)!==a.end-1||owned.size!==names.length||
         literalPacket&&(group.length<3||a.end-a.begin!==group.length||pos.some((n,i)=>n!==a.begin+i))){
        output.push(first);continue;
      }
      let valid=true;
      for(const v of values)forEachIdentifier(v,n=>{if(owned.has(n))valid=false;});
      const ops=a.p.instructions,raw=ops.slice(a.begin,a.end);
      if(!valid||pos.some((j,i)=>ops.slice(j+1,a.end).some(op=>op.defs.includes(base+i)||op.uses.includes(base+i)))){
        output.push(first);continue;
      }
      const site=raw.filter(op=>op.opcode===Opcode.CALL);
      if(literalPacket){
        // Distinct live source slots loaded consecutively from literal
        // constants on one physical line. A common declaration preserves
        // every initializer, binding and capture; no formerly visible
        // declaration is needed by a literal RHS. Require a true scalar
        // load rather than trying to reverse-fold a reduced expression.
        valid=raw.every((op,i)=>{
          const value=values[i]!;
          if(value.kind!=="literal"||op.a!==base+i)return false;
          if(op.opcode===Opcode.LOADN)return Object.is(value.value,op.d);
          if(op.opcode===Opcode.LOADNIL)return value.value===null;
          if(op.opcode===Opcode.LOADB)return op.c===0&&value.value===(op.b!==0);
          if(op.opcode!==Opcode.LOADK&&op.opcode!==Opcode.LOADKX)return false;
          const k=a.p.constants[op.constantIndex??-1];
          return !!k&&((k.kind==="string"||k.kind==="number"||k.kind==="boolean")&&Object.is(k.value,value.value)||
            k.kind==="nil"&&value.value===null);
        });
      }else if(site.length||values.some(call)){
        const ceiling=base+group.length;
        valid=site.length===group.length&&values.every((v,i)=>{
          const x=site[i], out=ops[pos[i]!];
          if(!call(v)||!x||!out||v.evaluation!.ownerProtoId!==a.p.id||
             sourcePc(a.p.id,v.evaluation!.pc)!==x.pc||x.b!==v.args.length+1||x.c!==2)return false;
          return i===group.length-1?x===out&&x.a===base+i:
            x.a>=ceiling&&out.opcode===Opcode.MOVE&&out.b===x.a&&ops[pos[i]!-1]===x;
        });
      }else valid=raw.every(op=>rawOperators.has(op.opcode));
      if(!valid){output.push(first);continue;}
      output.push({kind:"local",names,values,nativeDeclarationSlots:group.map(r=>r.definition!),
        ...(group.some(s=>s.types)?{types:group.map(s=>s.types?.[0])}:{})});
      i+=group.length-1;changed=true;
    }
    return changed?{...b,statements:output}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
