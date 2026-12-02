import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Call=Extract<Expression,{kind:"call"}>;
type Region=NonNullable<Call["nativeGuardRegion"]>;
const call=(row:Statement|undefined):Call|undefined=>row?.kind==="expression-stmt"&&
  row.expression.kind==="call"&&row.expression.nativeGuardRegion?row.expression:undefined;
const inert=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX]);

/** Collapse a nested inline sequence only when another retained source
 * function owns that complete sequence of original guard regions. The
 * shared wrapper cannot hide an extra native call, global read or branch. */
export function recoverNativeGuardSequences(ast:Chunk,module:BytecodeModule):Chunk{
  const {bindings}=analyzeBindings(ast.body);
  const reads=new Map<Expression,LexicalBinding|null>(),names=new Map<string,number>();
  const declarations=new Map<Statement,LexicalBinding[]>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    for(const read of b.reads)reads.set(read.node,reads.has(read.node)&&reads.get(read.node)!==b?null:b);
    const row=b.declaration as Statement,group=declarations.get(row)??[];
    group.push(b);declarations.set(row,group);
  }
  const cache=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const p=module.prototypes[id],raw=p&&normalizationSource(p);
    if(!p||!raw||raw.instructions.length>20_000)return;
    const at=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const mapped=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    return {raw,at,mapped};
  }
  function layout(id:number){if(!cache.has(id))cache.set(id,evidence(id));return cache.get(id);}
  function adjacency(region:readonly Region[],{complete=false}={}):boolean{
    if(!region.length||region.some(x=>x.ownerProtoId!==region[0]!.ownerProtoId))return false;
    const w=layout(region[0]!.ownerProtoId);if(!w)return false;
    let prev=complete?0:(w.at.get(region[0]!.firstPc)??-1);
    if(prev<0)return false;
    for(const r of region){
      const a=w.at.get(r.firstPc),b=w.at.get(r.endPc);
      if(a===undefined||b===undefined||a<prev||b<=a||a-prev>8)return false;
      for(let i=prev;i<a;i++){
        const op=w.raw.instructions[i]!;
        if(!inert.has(op.opcode)||op.jumpTarget!==undefined)return false;
      }
      prev=b;
    }
    if(!complete)return true;
    const remaining=w.raw.instructions.slice(prev);
    return remaining.length===1&&remaining[0]!.opcode===Opcode.RETURN&&remaining[0]!.b===1;
  }
  const main=layout(module.mainProtoId);
  if(!main)return ast;
  type Helper={fn:Fn;id:number;rows:Call[];params:Map<LexicalBinding,number>;root:number};
  const helpers:Helper[]=[];
  for(const [n,fn] of ast.body.statements.entries()){
    if(fn.kind!=="function-decl"||!fn.local||fn.isVararg||!fn.params.length||fn.params.length>6||
       names.get(fn.name)!==1||fn.creationSite?.ownerProtoId!==module.mainProtoId||
       fn.body.statements.length<2||fn.body.statements.length>6)continue;
    const owner=declarations.get(fn)??[],lexical=owner.find(b=>b.scope===ast.body);
    if(!lexical||lexical.writes.length)continue;
    const where=main.at.get(main.mapped.get(fn.creationSite.pc)??-1),op=where===undefined?undefined:main.raw.instructions[where];
    if(!op)continue;
    const k=main.raw.constants[op.d],id=op.opcode===Opcode.NEWCLOSURE?main.raw.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const rows=fn.body.statements.map(call);
    if(id===undefined||rows.some(r=>!r||r.nativeGuardRegion?.ownerProtoId!==id)||
       !adjacency(rows.map(r=>r!.nativeGuardRegion!),{complete:true}))continue;
    const params=new Map(owner.filter(b=>b.scope===fn.body&&b.declarationIndex!==undefined&&!b.captured&&!b.writes.length)
      .map(b=>[b,b.declarationIndex!]));
    if(params.size!==fn.params.length)continue;
    helpers.push({fn,id,rows:rows as Call[],params,root:n});
  }
  if(!helpers.length)return ast;
  const owner=new Map<object,number|null>();let fuel=85_000,edits=0;
  for(const [n,s] of ast.body.statements.entries()){
    const jobs:unknown[]=[s],seen=new Set<object>();
    while(jobs.length){
      const v=jobs.pop();
      if(!v||typeof v!=="object"||seen.has(v))continue;
      if(--fuel<0)return ast;
      seen.add(v);owner.set(v,owner.has(v)&&owner.get(v)!==n?null:n);
      jobs.push(...Object.values(v));
    }
  }
  function fit(h:Helper,rows:Statement[],i:number):{args:Expression[];region:Region}|undefined{
    if(i+h.rows.length>rows.length)return;
    const at=owner.get(rows[i]!);
    if(at===undefined||at===null||at<=h.root)return;
    const args=new Map<number,Expression>(),regions:Region[]=[];
    for(let q=0;q<h.rows.length;q++){
      if(--fuel<0)return;
      const a=h.rows[q]!,b=call(rows[i+q]);
      if(!b?.nativeGuardRegion||b.nativeGuardRegion.helperProtoId!==a.nativeGuardRegion?.helperProtoId||
         b.nativeGuardRegion.ownerProtoId===h.id||a.args.length!==b.args.length)return;
      regions.push(b.nativeGuardRegion);
      for(let k=0;k<a.args.length;k++){
        const x=a.args[k]!,y=b.args[k]!;
        if(x.kind==="literal"){
          if(y.kind!=="literal"||!Object.is(x.value,y.value))return;
          continue;
        }
        const own=x.kind==="identifier"?reads.get(x):undefined,n=own?h.params.get(own):undefined;
        if(n===undefined)return;
        const reading=y.kind==="identifier"?reads.get(y):undefined;
        // No statement between these sealed guards can write the caller
        // cell. Later writes outside the packet do not make it observable.
        if(y.kind!=="literal"&&(!reading||reading.captured))return;
        const prior=args.get(n);
        if(prior&&(prior.kind==="literal"?y.kind!=="literal"||!Object.is(prior.value,y.value):
           !reading||reads.get(prior)!==reading))return;
        args.set(n,y);
      }
    }
    if(args.size!==h.params.size||!adjacency(regions))return;
    return {args:Array.from({length:h.params.size},(_,i)=>args.get(i)!),
      region:{ownerProtoId:regions[0]!.ownerProtoId,helperProtoId:h.id,firstPc:regions[0]!.firstPc,endPc:regions.at(-1)!.endPc}};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const row=b.statements[i]!;
      if(edits>=24||fuel<0||!call(row)){out.push(row);continue;}
      const choices=helpers.flatMap(h=>{const result=fit(h,b.statements,i);return result?[{h,...result}]:[];});
      if(choices.length!==1){out.push(row);continue;}
      const {h,args,region}=choices[0]!;
      out.push({kind:"expression-stmt",expression:{kind:"call",callee:ident(h.fn.name),args,open:false,nativeGuardRegion:region}});
      i+=h.rows.length-1;edits++;
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return body===ast.body?ast:{...ast,body};
}
