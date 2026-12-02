import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction as Op} from "../decode/DecodedInstruction.js";

type F=Extract<Statement,{kind:"function-decl"}>;
const scalar=(p:Prototype,op:Op):{value:unknown}|undefined=>{
  if(op.opcode===Opcode.LOADB&&op.c===0)return {value:op.b!==0};
  if(op.opcode===Opcode.LOADN)return {value:op.d};
  if(op.opcode===Opcode.LOADNIL)return {value:null};
  if(op.opcode!==Opcode.LOADK&&op.opcode!==Opcode.LOADKX)return;
  const k=p.constants[op.constantIndex??-1];
  if(k?.kind==="boolean"||k?.kind==="number"||k?.kind==="string")return {value:k.value};
};

/** Recover a zero-argument captured predicate with one conditional field
 * read. Both the captured test and the table object must resolve to the
 * exact same native root cells, and the full source-line/return packet
 * must match before adding a call. */
export function recoverNativeCapturedReadDecisions(ast:Chunk,mod:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false},main=mod.prototypes[mod.mainProtoId],raw=main&&normalizationSource(main);
  if(!main||!raw?.lineInfo||raw.instructions.length>20_000)return none;
  const rows=ast.body.statements;
  if(!rows.some(s=>s.kind==="function-decl"&&s.local&&s.params.length===0&&!s.isVararg))return none;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug","_G","require"].some(g=>globals.has(g)))return none;
  const byRead=new Map<object,LexicalBinding|null>(),names=new Map<string,number>(),definitions=new Map<Statement,LexicalBinding>();
  for(const b of bindings){
    if(b.scope===ast.body&&b.declaration.kind==="function-decl")definitions.set(b.declaration,b);
    names.set(b.name,(names.get(b.name)??0)+1);
    for(const use of b.reads)byRead.set(use.node,byRead.has(use.node)&&byRead.get(use.node)!==b?null:b);
  }
  const src=new Map(main.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const slots=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
  function child(s:F){
    if(s.creationSite?.ownerProtoId!==main!.id)return;
    const at=slots.get(src.get(s.creationSite.pc)??-1);
    if(at===undefined)return;
    const node=raw!.instructions[at]!,k=raw!.constants[node.d];
    const id=node.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[node.d]:
      node.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const p=mod.prototypes[id??-1];
    if(!p)return;
    const body=normalizationSource(p);
    const caps=raw!.instructions.slice(at+1,at+1+body.numUpvalues);
    if(!body.lineInfo||body.feedback.length||body.instructions.length>3_000||body.maxStackSize>90||
       caps.length!==body.numUpvalues||caps.some(op=>op.opcode!==Opcode.CAPTURE||
       op.capture?.type!==CaptureType.VAL&&op.capture?.type!==CaptureType.REF))return;
    return {body,caps,creation:node.pc};
  }
  function guess(e:Expression){
    if(e.kind!=="if-expr"||e.branches.length||e.test.kind!=="identifier"||
       e.consequent.kind!=="property"||e.consequent.object.kind!=="identifier"||
       e.alternate.kind!=="literal")return;
    const a=byRead.get(e.test),b=byRead.get(e.consequent.object);
    if(!a||!b||a===b||a.scope!==ast.body||b.scope!==ast.body)return;
    return {a,b,key:e.consequent.name,other:e.alternate.value};
  }
  type Model=NonNullable<ReturnType<typeof child>>;
  type Shape=NonNullable<ReturnType<typeof guess>>;
  function packet(model:Model,at:number,shape:Shape,retained=false){
    const p=model.body,ops=p.instructions.slice(at,at+7);
    if(ops.length!==7)return;
    const [a,gate,b,read,yes,no,end]=ops as [Op,Op,Op,Op,Op,Op,Op];
    if(a.opcode!==Opcode.GETUPVAL||gate.opcode!==Opcode.JUMPIFNOT||gate.a!==a.a||gate.jumpTarget!==no.pc||
       b.opcode!==Opcode.GETUPVAL||read.opcode!==Opcode.GETTABLEKS||read.b!==b.a||no.a!==read.a)return;
    const returns=yes.opcode===Opcode.RETURN&&yes.b===2&&yes.a===read.a&&
      end.opcode===Opcode.RETURN&&end.b===2&&end.a===no.a;
    if(!returns&&(retained||yes.opcode!==Opcode.JUMP||yes.jumpTarget!==end.pc))return;
    const k=p.constants[read.constantIndex??-1],v=scalar(p,no);
    if(k?.kind!=="string"||k.value!==shape.key||!v||!Object.is(v.value,shape.other))return;
    const x=model.caps[a.b]?.capture,y=model.caps[b.b]?.capture;
    if(!x||!y||x.source===y.source)return;
    const lines=ops.slice(0,6).map(op=>lineAt(p,op.pc));
    if(lines.some(v=>!v)||new Set(lines).size<3)return;
    if(p.instructions.some(op=>op.jumpTarget!==undefined&&
      (op.pc<a.pc||op.pc>end.pc)&&op.jumpTarget>a.pc&&op.jumpTarget<end.pc))return;
    return {x,y,lines};
  }
  const available=rows.flatMap((row,index)=>{
    if(row.kind!=="function-decl"||!row.local||row.params.length||row.isVararg||row.body.statements.length!==1||
       names.get(row.name)!==1||globals.has(row.name))return [];
    const r=row.body.statements[0],b=definitions.get(row),p=child(row);
    if(!b||b.writes.length||!p||p.body.instructions.length!==7||r?.kind!=="return"||r.values.length!==1)return [];
    const seal=guess(r.values[0]!);
    if(!seal)return [];
    const pattern=packet(p,0,seal,true);
    return pattern?[{row,index,p,seal,pattern}]:[];
  });
  if(!available.length)return none;
  const replacements=new Map<object,object>();
  for(const [index,fn] of rows.entries()){
    if(fn.kind!=="function-decl")continue;
    const p=child(fn);if(!p)continue;
    let budget=2000;
    const work:unknown[]=[fn.body],seen=new Set<object>();
    const candidates:Array<{node:Expression;fn:F}>=[];
    while(work.length&&budget-->=0){
      const x=work.pop();
      if(!x||typeof x!=="object"||seen.has(x))continue;
      seen.add(x);
      const e=x as Expression;
      if(e.kind==="function-expr"||(x as Statement).kind==="function-decl")continue;
      if(e.kind==="if-expr"){
        const q=guess(e);
        if(q){
          const matches=available.filter(h=>{
            if(h.index>=index||h.seal.a!==q.a||h.seal.b!==q.b||h.seal.key!==q.key||!Object.is(h.seal.other,q.other))return false;
            const s=p.body.instructions.flatMap((op,i)=>op.opcode===Opcode.GETUPVAL&&lineAt(p.body,op.pc)===h.pattern.lines[0]?
              [packet(p,i,q)].filter(k=>k!==undefined):[]);
            if(s.length!==1)return false;
            const k=s[0]!;
            if(![k.x,k.y].every((c,j)=>{
              const a=[h.pattern.x,h.pattern.y][j]!;
              return a.type===c.type&&a.source===c.source;
            })||!k.lines.every((line,i)=>line===h.pattern.lines[i]))return false;
            return !raw.instructions.some(op=>op.pc>h.p.creation&&op.pc<p.creation&&
              [k.x,k.y].some(c=>c.type===CaptureType.REF?op.opcode===Opcode.CLOSEUPVALS&&c.source>=op.a:
                op.defs.includes(c.source)||op.opcode===Opcode.CALL&&op.c===0&&op.a<=c.source));
          });
          if(matches.length===1)candidates.push({node:e,fn:matches[0]!.row});
        }
      }
      work.push(...Object.values(x));
    }
    if(budget<0)continue;
    for(const entry of candidates)
      if(candidates.filter(x=>x.fn===entry.fn).length===1)
        replacements.set(entry.node,{kind:"paren",expression:{kind:"call",callee:ident(entry.fn.name),args:[],open:false}});
  }
  return replacements.size?{ast:replaceReferences(ast,replacements),requiresOptimization2:true}:none;
}
