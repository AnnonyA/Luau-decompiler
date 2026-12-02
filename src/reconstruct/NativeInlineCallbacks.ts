import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Local=Extract<Statement,{kind:"local"}>;
type Callback=Extract<Expression,{kind:"function-expr"}>;
type Call=Extract<Expression,{kind:"call"}>;
const unparen=(v:Expression):Expression=>v.kind==="paren"?unparen(v.expression):v;
const resultsOf=(s:Statement):Expression|undefined=>s.kind==="expression-stmt"?s.expression:
  (s.kind==="local"||s.kind==="return")&&s.values.length===1?s.values[0]:undefined;
const callback=(s:Statement|undefined):Callback|undefined=>{
  if(s?.kind!=="local"||s.names.length!==1||s.values.length!==1)return;
  const f=s.values[0]!;
  if(f.kind==="function-expr"&&!f.debugName&&f.creationSite&&!f.closureIdentity?.inlineCaptureInitializer)return f;
};

/** Fold consecutive anonymous callback arguments back into a physical CALL.
 * The untouched native packet, not its pretty-printed AST position, proves
 * the receiver lookup's position and each callback argument register.
 * A genuine FASTPCALL has its own late fallback lookup. Exclude shared
 * closure pools and intermediate control
 * entries, and retain every other argument in its original position. */
export function recoverNativeInlineCallbacks(ast:Chunk,module:BytecodeModule):Chunk{
  const {bindings,globals}=analyzeBindings(ast.body);
  const reads=new Map<object,LexicalBinding|null>(),locals=new Map<Statement,LexicalBinding>();
  for(const b of bindings){
    for(const r of b.reads)reads.set(r.node,reads.has(r.node)?null:b);
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)locals.set(b.declaration,b);
  }
  const cache=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const proto=module.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!raw||raw.instructions.length>35_000)return;
    const targets=new Set(raw.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    const slots=new Map<number,number>(),index=new Map<number,number>();
    raw.instructions.forEach((op,i)=>{
      index.set(op.pc,i);
      if(op.opcode===Opcode.DUPCLOSURE)slots.set(op.d,(slots.get(op.d)??0)+1);
    });
    const mapped=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    return {raw,targets,slots,index,mapped};
  }
  let fuel=65_000;
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    let changed=false;
    for(const s of b.statements){
      const initial=resultsOf(s), outer=initial&&unparen(initial);
      if(--fuel<0||!out.length||outer?.kind!=="call"||outer.open||!outer.evaluation||
         outer.nativeScalarWrapper||!outer.args.length||outer.args.length>8||outer.callee.kind!=="identifier"){
        out.push(s);continue;
      }
      const id=outer.evaluation.ownerProtoId;
      if(!cache.has(id))cache.set(id,evidence(id));
      const ev=cache.get(id);
      const sinkIndex=ev?.index.get(ev.mapped.get(outer.evaluation.pc)??-1);
      if(!ev||sinkIndex===undefined){out.push(s);continue;}
      const {raw,targets,slots,index,mapped}=ev,sink=raw.instructions[sinkIndex]!;
      if(sink.opcode!==Opcode.CALL||sink.b!==outer.args.length+1||targets.has(sink.pc)){
        out.push(s);continue;
      }

      // Adjacent callback declarations must form the leading argument prefix.
      const candidates:Array<{decl:Local;fn:Callback}>=[];
      for(let offset=1;offset<=Math.min(out.length,outer.args.length,6);offset++){
        const decl=out[out.length-offset]!,fn=callback(decl);
        if(!fn)break;
        candidates.unshift({decl:decl as Local,fn});
      }
      if(!candidates.length){out.push(s);continue;}
      const first=candidates[0]!,creation=mapped.get(first.fn.creationSite!.pc),
        firstIndex=creation===undefined?undefined:index.get(creation);
      const late=raw.instructions[sinkIndex-2],fallback=raw.instructions[sinkIndex-1];
      const fast=late?.opcode===Opcode.FASTPCALL && late.jumpTarget===sink.pc+sink.width &&
        !targets.has(late.pc)&&fallback?.opcode===Opcode.GETIMPORT&&!targets.has(fallback.pc)&&
        late.b===outer.args.length&&(late.a===0||late.a===1)&&!outer.preserveBoundary;
      const get=fast?fallback:firstIndex===undefined?undefined:raw.instructions[firstIndex-1];
      const packetEnd=fast?sinkIndex-2:sinkIndex;
      if(!get||firstIndex===undefined||firstIndex>=packetEnd||
         first.fn.creationSite?.ownerProtoId!==id||get.a!==sink.a||
         get.opcode!==Opcode.GETGLOBAL&&get.opcode!==Opcode.GETIMPORT){
        out.push(s);continue;
      }
      const constant=raw.constants[get.constantIndex??-1];
      const name=constant?.kind==="string"?constant.value:
        constant?.kind==="import"&&constant.path.length===1?constant.path[0]:undefined;
      const callee=outer.callee, calleeRef=reads.get(callee);
      // Keep the established late-lookup fence inside a callable body.
      // Recompilation can inline that body into another owner and change
      // its callback pools or native protected-call lowering.
      if(!name||reads.has(callee)&&!calleeRef||fast&&
         (id!==module.mainProtoId||calleeRef||name!==(late.a===0?"pcall":"xpcall")||candidates.length!==(late.a===0?1:2))){
        out.push(s);continue;
      }
      if(calleeRef){
        // Leave an earlier staged global in place. Its relative position
        // and any exposed call-boundary fence stay exactly as rendered.
        const declaration=out[out.length-candidates.length-1];
        const same=declaration?.kind==="local"&&calleeRef.declaration===declaration&&
          declaration.definition?.prototypeId===id&&declaration.definition.pc===get.pc&&
          declaration.values[0]?.kind==="identifier"&&declaration.values[0].name===name&&
          !reads.has(declaration.values[0])&&!calleeRef.writes.length;
        if(!same){out.push(s);continue;}
      }else if(!globals.has(callee.name)||callee.name!==name){out.push(s);continue;}

      let at=firstIndex,valid=true;
      for(const [ordinal,{fn,decl}] of candidates.entries()){
        const node=unparen(outer.args[ordinal]!),b0=locals.get(decl),site=fn.creationSite!,alloc=raw.instructions[at];
        if(node.kind!=="identifier"||reads.get(node)!==b0||!b0||b0.scope!==b||b0.captured||
           b0.writes.length||b0.reads.length!==1||b0.reads[0]!.statement!==s||
           site.ownerProtoId!==id||mapped.get(site.pc)!==alloc?.pc||!alloc||
           alloc.a!==sink.a+ordinal+1||targets.has(alloc.pc)&&(!fast||ordinal!==0)||
           raw.locals.some(l=>l.register===alloc.a&&l.startPc<=sink.pc&&l.endPc>alloc.pc)){
          valid=false;break;
        }
        let child:number|undefined;
        if(alloc.opcode===Opcode.DUPCLOSURE){
          const k=raw.constants[alloc.d];
          if(k?.kind!=="closure"||slots.get(alloc.d)!==1||fn.closureIdentity?.childProtoId!==k.protoId||
             fn.closureIdentity.constantIndex!==alloc.d){valid=false;break;}
          child=k.protoId;
        }else if(alloc.opcode===Opcode.NEWCLOSURE&&!fn.closureIdentity)child=raw.childProtoIds[alloc.d];
        const captures=child===undefined?undefined:module.prototypes[child]?.numUpvalues;
        if(captures===undefined){valid=false;break;}
        for(let i=1;i<=captures;i++){
          const cap=raw.instructions[at+i];
          if(cap?.opcode!==Opcode.CAPTURE||targets.has(cap.pc)){valid=false;break;}
        }
        if(!valid)break;
        at+=1+captures;
      }
      if(!valid||at>packetEnd||packetEnd-at>96){out.push(s);continue;}
      // Later operands may be effectful, but no path can enter our prefix
      // and no intervening instruction may rewrite a prepared slot.
      const ceiling=sink.a+candidates.length;
      for(let i=at;i<packetEnd;i++){
        const op=raw.instructions[i]!;
        if(targets.has(op.pc)||op.defs.some(r=>r>=sink.a&&r<=ceiling)||
           op.jumpTarget!==undefined||isFastCall(op.opcode)||
           op.call?.argumentCount==="multret"||op.call?.resultCount==="multret"){
          valid=false;break;
        }
      }
      if(!valid){out.push(s);continue;}
      const move:Call={...outer,args:[...candidates.map(c=>c.fn),...outer.args.slice(candidates.length)]};
      const value=initial===outer?move:{kind:"paren",expression:move} as const;
      out.length-=candidates.length;
      if(s.kind==="expression-stmt")out.push({...s,expression:value});
      else if(s.kind==="local"||s.kind==="return")out.push({...s,values:[value]});
      else throw Error("unexpected native callback sink");
      changed=true;
    }
    return changed?{...b,statements:out}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
