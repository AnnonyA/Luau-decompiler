import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Local=Extract<Statement,{kind:"local"}>;
type Call=Extract<Expression,{kind:"call"}>;
const expr=(x:Expression):Expression=>x.kind==="paren"?expr(x.expression):x;
const plain=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,Opcode.GETUPVAL]);
const math=new Set([Opcode.ADD,Opcode.ADDK,Opcode.SUB,Opcode.SUBK,Opcode.SUBRK,Opcode.MUL,Opcode.MULK,
  Opcode.DIV,Opcode.DIVK,Opcode.DIVRK,Opcode.MOD,Opcode.MODK,Opcode.IDIV,Opcode.IDIVK,Opcode.POW,Opcode.POWK,Opcode.MINUS,Opcode.LENGTH]);
const binary=new Set(["+","-","*","/","//","%","^"]);
const noEnv=new Set(["getfenv","setfenv","debug","require","_G"]);

/** Recover an exact fixed native multi-result inline region in a lexical
 * caller. No pack reconstruction: the debug tuple's complete destination
 * interval and the retained helper's RETURN width must agree. */
export function recoverNativeInlineTuples(ast:Chunk,mod:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const out={ast,requiresOptimization2:false};
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if([...noEnv].some(k=>globals.has(k)))return out;
  const refs=new Map<Expression,LexicalBinding|null>(),decl=new Map<Statement,LexicalBinding[]>();
  const counts=new Map<string,number>();
  for(const b of bindings){
    counts.set(b.name,(counts.get(b.name)??0)+1);
    const key=b.declaration as Statement,list=decl.get(key)??[];list.push(b);decl.set(key,list);
    for(const r of b.reads)refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  const sites=new Map<number,ReturnType<typeof models>>();
  function models(id:number){
    const proto=mod.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!proto||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20_000)return;
    const positions=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const original=new Map(proto.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const entries=new Set(raw.instructions.filter(op=>!isFastCall(op.opcode)&&op.jumpTarget!==undefined).map(op=>op.jumpTarget!));
    return {raw,positions,original,entries};
  }
  function site(id:number){if(!sites.has(id))sites.set(id,models(id));return sites.get(id);}
  function signature(p:Prototype,first:number,end:number):string[]|undefined{
    const out:string[]=[];
    for(let i=first;i<end;i++){
      const op=p.instructions[i]!;
      if(isFastCall(op.opcode)){out.push("fast:"+op.a);continue;}
      if(op.jumpTarget!==undefined)return;
      if(op.opcode===Opcode.CALL){
        if(!op.b||op.c!==2)return;
        out.push("call:"+op.b);continue;
      }
      if(op.opcode===Opcode.GETGLOBAL||op.opcode===Opcode.GETIMPORT){
        const k=p.constants[op.constantIndex??-1];
        if(k?.kind!=="string"&&k?.kind!=="import")return;
        out.push("get:"+JSON.stringify(k.kind==="string"?[k.value]:k.path));continue;
      }
      if(math.has(op.opcode)){
        const k=p.constants[op.constantIndex??-1];
        let immediate="";
        if(k&&"value" in k){
          if(typeof k.value==="number"){
            const raw=new DataView(new ArrayBuffer(8));raw.setFloat64(0,k.value);
            immediate="number:"+raw.getBigUint64(0).toString(16);
          }else immediate=k.kind+":"+String(k.value);
        }
        out.push("op:"+op.opcode+":"+immediate);
        continue;
      }
      if(!plain.has(op.opcode))return;
    }
    return out;
  }
  const main=site(mod.mainProtoId);
  if(!main)return out;
  type Helper={fn:Fn,id:number;raw:Prototype;values:Expression[];params:Map<LexicalBinding,number>;signature:string[];lines:Set<number>;root:number;sourceCalls:number};
  const helpers:Helper[]=[];
  for(const [n,fn] of ast.body.statements.entries()){
    if(fn.kind!=="function-decl"||!fn.local||fn.isVararg||!fn.params.length||fn.params.length>6||
       counts.get(fn.name)!==1||fn.creationSite?.ownerProtoId!==mod.mainProtoId||
       fn.body.statements.length!==1||fn.body.statements[0]?.kind!=="return")continue;
    const values=fn.body.statements[0].values,owner=decl.get(fn)??[],b=owner.find(x=>x.scope===ast.body);
    if(values.length<2||values.length>4||!b||b.writes.length)continue;
    const row=main.positions.get(main.original.get(fn.creationSite.pc)??-1),create=row===undefined?undefined:main.raw.instructions[row];
    if(!create)continue;
    const k=main.raw.constants[create.d],id=create.opcode===Opcode.NEWCLOSURE?main.raw.childProtoIds[create.d]:
      create.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const p=id===undefined?undefined:site(id)?.raw;
    if(!p||id===undefined||p.instructions.length>50||p.isVararg||p.numParams!==fn.params.length)continue;
    const ret=p.instructions.at(-1);
    if(ret?.opcode!==Opcode.RETURN||ret.b!==values.length+1)continue;
    const packet=signature(p,0,p.instructions.length-1);
    if(!packet)continue;
    const sourceCalls=packet.filter(op=>op.startsWith("call:")).length;
    // A no-CALL arithmetic tuple can still carry the retained helper's
    // source line and all of its physical operators. Opposite paths and
    // partial two-op lookalikes do not certify a whole packet.
    if(sourceCalls===1||sourceCalls===0&&packet.filter(op=>op.startsWith("op:")).length<4)continue;
    const params=new Map(owner.filter(x=>x.scope===fn.body&&x.declarationIndex!==undefined&&!x.captured&&!x.writes.length)
      .map(x=>[x,x.declarationIndex!]));
    if(params.size!==fn.params.length)continue;
    const lines=new Set(p.instructions.slice(0,-1).flatMap(op=>{const l=lineAt(p,op.pc);return l?[l]:[];}));
    helpers.push({fn,id,raw:p,values,params,signature:packet,lines,root:n,sourceCalls});
  }
  if(!helpers.length)return out;
  const owner=new Map<object,number|null>();let fuel=95_000,edits=0;
  for(const [n,s] of ast.body.statements.entries()){
    const tasks:unknown[]=[s],seen=new Set<object>();
    while(tasks.length){
      const v=tasks.pop();
      if(!v||typeof v!=="object"||seen.has(v))continue;
      if(--fuel<0)return out;
      seen.add(v);owner.set(v,owner.has(v)&&owner.get(v)!==n?null:n);
      tasks.push(...Object.values(v));
    }
  }
  type Definition=NonNullable<Local["definition"]>;
  function match(s:Local,h:Helper,producers:readonly Definition[]|undefined=undefined,anchor:Statement=s):Expression[]|undefined{
    const d=s.debugDeclaration??(producers?{prototypeId:producers[0]!.prototypeId,register:producers[0]!.register,startPc:-1,endPc:-1}:undefined);
    const top=owner.get(anchor);
    if(!d||d.prototypeId===h.id||top===undefined||top===null||top<=h.root||
       s.names.length!==h.values.length||s.values.length!==h.values.length)return;
    const prototype=site(h.id),caller=site(d.prototypeId);
    if(!prototype||!caller)return;
    const a=prototype,b=caller;
    if(producers&&b.raw.locals.length)return;
    const args=new Map<number,Expression>(),calls=new Set<number>();
    let latest=-1;
    function unify(p:Expression,v:Expression,depth=0):boolean{
      if(--fuel<0||depth>20)return false;
      p=expr(p);v=expr(v);
      if(p.kind==="literal")return v.kind==="literal"&&Object.is(p.value,v.value);
      if(p.kind==="identifier"){
        const x=refs.get(p),slot=x?h.params.get(x):undefined;
        if(slot===undefined)return !!x&&x.scope===ast.body&&!x.writes.length&&v.kind==="identifier"&&refs.get(v)===x;
        const y=v.kind==="identifier"?refs.get(v):undefined;
        if(v.kind!=="literal"&&(!y||y.captured||y.writes.length))return false;
        const previous=args.get(slot);
        if(previous&&(previous.kind==="literal"?v.kind!=="literal"||!Object.is(previous.value,v.value):
           !y||refs.get(previous)!==y))return false;
        args.set(slot,v);return true;
      }
      if(p.kind==="unary")return v.kind==="unary"&&p.op===v.op&&(p.op==="-"||p.op==="#")&&unify(p.argument,v.argument,depth+1);
      if(p.kind==="binary")return v.kind==="binary"&&p.op===v.op&&binary.has(p.op)&&
        unify(p.left,v.left,depth+1)&&unify(p.right,v.right,depth+1);
      if(p.kind!=="call"||v.kind!=="call"||p.open||v.open||p.preserveBoundary||v.preserveBoundary||
         p.callee.kind!=="identifier"||v.callee.kind!=="identifier"||p.callee.name!==v.callee.name)return false;
      const r=refs.get(p.callee);
      if(r?refs.get(v.callee)!==r||r.scope!==ast.body||r.writes.length:
        refs.has(p.callee)||refs.has(v.callee)||!globals.has(p.callee.name)||globalWrites.has(p.callee.name))return false;
      if(p.args.length!==v.args.length||!p.args.every((e,i)=>unify(e,v.args[i]!,depth+1)))return false;
      const x=p.evaluation?.ownerProtoId===h.id?a.positions.get(a.original.get(p.evaluation.pc)??-1):undefined;
      const y=v.evaluation?.ownerProtoId===d!.prototypeId?b.positions.get(b.original.get(v.evaluation.pc)??-1):undefined;
      if(x===undefined||y===undefined||y<=latest)return false;
      const left=a.raw.instructions[x]!,right=b.raw.instructions[y]!;
      if(left.opcode!==Opcode.CALL||right.opcode!==Opcode.CALL||left.b!==right.b||left.c!==2||right.c!==2||
         lineAt(a.raw,left.pc)!==lineAt(b.raw,right.pc))return false;
      latest=y;calls.add(y);return true;
    }
    if(!h.values.every((e,i)=>unify(e,s.values[i]!))||args.size!==h.params.size||calls.size!==h.sourceCalls)return;
    const finish=producers?.at(-1);
    const finishPc=finish?b.original.get(finish.pc):undefined;
    const finishIndex=finishPc===undefined?undefined:b.positions.get(finishPc);
    const opening=b.original.get(d.startPc),end=producers?(finishIndex===undefined?undefined:finishIndex+1):
      opening===undefined?undefined:b.positions.get(opening);
    if(end===undefined||end<1||h.sourceCalls&&(end<=latest||end-latest>8))return;
    let start=h.sourceCalls?Math.min(...calls):end-1,ops=b.raw.instructions;
    if(!h.sourceCalls&&!h.lines.has(lineAt(b.raw,ops[start]!.pc)??-1))return;
    while(start>0&&end-start<55&&ops[start-1]!.opcode!==Opcode.CALL&&
      h.lines.has(lineAt(b.raw,ops[start-1]!.pc)??-1))start--;
    if(ops.slice(start,end).some((op,i)=>!h.lines.has(lineAt(b.raw,op.pc)??-1)||
      i>0&&b.entries.has(op.pc)||op.opcode===Opcode.CALL&&!calls.has(start+i)))return;
    const candidate=signature(b.raw,start,end);
    if(!candidate||candidate.length!==h.signature.length||candidate.some((e,i)=>e!==h.signature[i]))return;
    for(let i=0;i<s.names.length;i++){
      if(!producers&&!b.raw.locals.some(l=>l.register===d.register+i&&l.startPc===opening&&l.endPc>opening!))return;
      const def=[...ops.slice(start,end)].reverse().find(op=>op.defs.includes(d.register+i));
      if(!def||def.opcode===Opcode.CALL&&def.c!==2||
         producers&&b.original.get(producers[i]!.pc)!==def.pc)return;
    }
    return Array.from({length:h.params.size},(_,i)=>args.get(i)!);
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const s=b.statements[i]!;
      if(edits>=32||fuel<0||s.kind!=="local"){rows.push(s);continue;}
      const results:Array<{h:Helper;args:Expression[];s:Local;len:number}>=[];
      if(s.debugDeclaration&&s.values.length>=2){
        for(const h of helpers){const args=match(s,h);if(args)results.push({h,args,s,len:1});}
      }else if(s.values.length>=2&&s.nativeDeclarationSlots?.length===s.values.length){
        for(const h of helpers){const args=match(s,h,s.nativeDeclarationSlots,s);if(args)results.push({h,args,s,len:1});}
      }else if(s.names.length===1&&s.values.length===1&&s.definition&&!s.definition.debugName&&
               !site(s.definition.prototypeId)?.raw.locals.length){
        // Stripped source has no shared debug declaration. Only adjacent,
        // distinct SSA locals with the actual consecutive native writes
        // may supply the same grouped destination. None is in another
        // initializer's lexical reads.
        const physical=s.definition,group:Local[]=[];
        for(let n=0;n<4&&i+n<b.statements.length;n++){
          const r=b.statements[i+n]!;
          if(r.kind!=="local"||r.names.length!==1||r.values.length!==1||r.debugDeclaration||
             r.definition?.prototypeId!==physical.prototypeId||r.definition.debugName||
             r.definition.register!==physical.register+n||group.some(shell=>shell.names[0]===r.names[0]))break;
          group.push(r);
          if(group.length<2)continue;
          const groupRows=new Set<Statement>(group);
          if(group.some(s0=>decl.get(s0)?.some(bind=>bind.reads.some(ref=>groupRows.has(ref.statement)))))continue;
          const candidate:Local={kind:"local",names:group.map(r=>r.names[0]!),values:group.map(r=>r.values[0]!),
            ...(group.some(r=>r.types?.[0])?{types:group.map(r=>r.types?.[0])}:{})};
          for(const h of helpers){const args=match(candidate,h,group.map(r=>r.definition!),s);
            if(args)results.push({h,args,s:candidate,len:group.length});}
        }
      }
      if(results.length!==1){rows.push(s);continue;}
      const {h,args,s:target,len}=results[0]!;
      edits++; rows.push({...target,values:[{kind:"call",callee:ident(h.fn.name),args,open:false}]});
      i+=len-1;
    }
    return rows.length===b.statements.length&&rows.every((r,i)=>r===b.statements[i])?b:{...b,statements:rows};
  });
  return edits?{ast:{...ast,body},requiresOptimization2:true}:out;
}
