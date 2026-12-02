import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {hasUnoptimizedLayout} from "../decode/SourceCompilerMode.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

const specials=new Set(["assert","type","typeof","rawset","rawget","rawequal","rawlen",
  "unpack","select","getmetatable","setmetatable","tonumber","tostring","require","getfenv","setfenv"]);
const compare=new Set([Opcode.JUMPIFLT,Opcode.JUMPIFLE,Opcode.JUMPIFNOTLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
const unparen=(e:Expression):Expression=>e.kind==="paren"?unparen(e.expression):e;
function boolEvidence(value:Expression):{prototypeId:number;pc:number;register?:number}|undefined{
  let e=unparen(value);
  for(let n=0;n<4&&e.kind==="unary"&&e.op==="not";n++)e=unparen(e.argument);
  return e.kind==="binary"?e.nativeBooleanResult??e.nativeComparisonOrigin:undefined;
}

/** Recover one effectful, eager operand from a physical GETTABLEKS
 * scratch cell whose register was later borrowed for a different result.
 * The property read stays before the comparison's other operand, and the
 * next independent write becomes the declaration of the later binding. */
function recoverReusedComparisonOperands(ast:Chunk,mod:BytecodeModule,allowStripped:boolean):Chunk{
  const {bindings}=analyzeBindings(ast.body);
  const locals=new Map(bindings.filter(b=>b.declaration.kind==="local").map(b=>[b.declaration,b]));
  const byProto=new Map<number,Map<number,ReturnType<typeof normalizationSource>["instructions"][number]>>();
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements,index=new Map(rows.map((s,i)=>[s,i]));
    const removed=new Set<Statement>(),changed=new Map<Statement,Statement>();
    for(let i=0;i+1<rows.length;i++){
      const first=rows[i]!,next=rows[i+1]!,own=locals.get(first);
      if(first.kind!=="local"||first.names.length!==1||first.values.length!==1||
         !first.definition||first.definition.debugName||first.debugDeclaration||
         "refCopy" in first.definition||"preserveRefSnapshot" in first.definition||
         !own||own.scope!==b||own.captured||own.writes.length===0||
         next.kind!=="local"||next.values.length!==1||next.names.length!==1||
         changed.has(first)||changed.has(next)||removed.has(next))continue;
      const value=first.values[0]!,evidence=boolEvidence(next.values[0]!);
      if(value.kind!=="property"||!evidence||evidence.prototypeId!==first.definition.prototypeId)continue;
      let e=unparen(next.values[0]!);
      for(let n=0;n<4&&e.kind==="unary"&&e.op==="not";n++)e=unparen(e.argument);
      if(e.kind!=="binary"||e.left.kind!=="identifier"||
         !own.reads.some(ref=>ref.node===e.left&&ref.statement===next&&ref.scope===b))continue;
      const write=own.writes[0]!,at=index.get(write.statement);
      if(at===undefined||at<=i+1||write.scope!==b||write.declarationRoot||
         write.statement.kind!=="assign"||write.statement.targets.length!==1||
         write.statement.targets[0]!==write.node||write.statement.values.length!==1||
         own.reads.some(read=>read.node!==e.left&&(index.get(read.statement)??-1)<=at)||
         own.writes.some(ref=>ref.scope!==b||(index.get(ref.statement)??-1)<at)||
         changed.has(write.statement)||removed.has(write.statement))continue;
      const proto=mod.prototypes[evidence.prototypeId],raw=proto&&normalizationSource(proto);
      if(!proto||!raw?.lineInfo||!raw.locals.length&&!allowStripped||raw.instructions.length>20_000)continue;
      if(!byProto.has(proto.id)){
        const orig=new Map(raw.instructions.map(op=>[op.pc,op]));
        const mapped=new Map<number,typeof raw.instructions[number]>();
        for(const op of proto.instructions){
          const v=orig.get(op.originalPc??op.pc);if(v)mapped.set(op.pc,v);
        }
        byProto.set(proto.id,mapped);
      }
      const sites=byProto.get(proto.id)!;
      const getter=sites.get(first.definition.pc),branch=sites.get(evidence.pc),reg=first.definition.register;
      const key=getter&&raw.constants[getter.constantIndex??-1],line=branch&&lineAt(raw,branch.pc);
      if(!getter||!branch||getter.opcode!==Opcode.GETTABLEKS||getter.a!==reg||
         key?.kind!=="string"||key.value!==value.name||getter.pc>=branch.pc||branch.pc-getter.pc>40||
         !compare.has(branch.opcode)||branch.a!==reg||!line||lineAt(raw,getter.pc)!==line||
         raw.locals.some(local=>local.register===reg&&local.startPc<=branch.pc&&local.endPc>getter.pc)||
         raw.instructions.some(op=>op.capture?.source===reg&&op.capture.type===CaptureType.REF||
           op.pc>getter.pc&&op.pc<branch.pc&&(op.defs.includes(reg)||op.jumpTarget!==undefined)||
           op.jumpTarget!==undefined&&op.jumpTarget>getter.pc&&op.jumpTarget<=branch.pc&&op.pc<=getter.pc))continue;
      if(!raw.locals.length){
        const later=boolEvidence(write.statement.values[0]!);
        const laterBranch=later?.prototypeId===proto.id?sites.get(later.pc):undefined;
        const at=laterBranch&&raw.instructions.indexOf(laterBranch);
        const a=at!==undefined?raw.instructions[at+1]:undefined,b=at!==undefined?raw.instructions[at+2]:undefined;
        const call=at!==undefined?raw.instructions[at+3]:undefined;
        if(!laterBranch||laterBranch.pc<=branch.pc||laterBranch.pc-branch.pc>48||
           !a||!b||a.opcode!==Opcode.LOADB||b.opcode!==Opcode.LOADB||a.a!==reg||b.a!==reg||
           !call||call.opcode!==Opcode.CALL||call.b<2||reg<=call.a||reg>=call.a+call.b||
           lineAt(raw,laterBranch.pc)!==line||lineAt(raw,call.pc)!==line||
           laterBranch.jumpTarget!==b.pc||a.jumpTarget!==call.pc)continue;
      }
      changed.set(next,replaceReferences(next,new Map([[e.left,value]])));
      changed.set(write.statement,{kind:"local",names:[own.name],values:write.statement.values});
      removed.add(first);
    }
    return removed.size?{...b,statements:rows.filter(s=>!removed.has(s)).map(s=>changed.get(s)??s)}:b;
  });
  return body===ast.body?ast:{...ast,body};
}

/** Restore all boolean arguments of a fixed native call. Raw forward
 * LOADB diamonds must completely cover ordered argument slots. Keep
 * the original callee lookup before any operand, and leave physical
 * debug locals, captures, open VM top and all ambiguous paths alone. */
export function recoverNativeBooleanPackets(ast:Chunk,mod:BytecodeModule):Chunk{
  // Native O0 reserves the global callee register above every live
  // source local before populating its fixed argument lane. With g1 the
  // original names are absent, but the complete original packet still
  // witnesses ephemeral argument slots, not merged source locals.
  const allowStripped=hasUnoptimizedLayout({...mod,prototypes:mod.prototypes.map(normalizationSource)});
  ast=recoverReusedComparisonOperands(ast,mod,allowStripped);
  const {bindings,globals}=analyzeBindings(ast.body),decls=new Map<Statement,LexicalBinding>(),refs=new Map<object,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)decls.set(b.declaration,b);
    for(const ref of b.reads)refs.set(ref.node,refs.has(ref.node)?null:b);
  }
  const cache=new Map<number,ReturnType<typeof native>>();
  function native(id:number){
    const proto=mod.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!proto||!raw?.lineInfo||!raw.locals.length&&!allowStripped||raw.instructions.length>20_000)return;
    const source=new Map(raw.instructions.map((i,j)=>[i.pc,j]));
    const positions=new Map(proto.instructions.map(i=>[i.pc,source.get(i.originalPc??i.pc)]));
    const incoming=new Map<number,number[]>();
    for(const i of raw.instructions)if(i.jumpTarget!==undefined){
      const list=incoming.get(i.jumpTarget)??[];list.push(i.pc);incoming.set(i.jumpTarget,list);
    }
    return {raw,ops:raw.instructions,positions,incoming};
  }
  let budget=50_000;
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements,index=new Map(rows.map((s,i)=>[s,i]));
    const remove=new Set<Statement>(),declare=new Map<Statement,string>(),replace=new Map<Statement,Statement>();
    const occupied=new Set<Statement>();
    for(let j=2;j<rows.length;j++){
      if(--budget<0)break;
      const s=rows[j]!;
      if(s.kind!=="expression-stmt")continue;
      const outer=unparen(s.expression);
      if(outer.kind!=="call"||outer.callee.kind!=="identifier"||!outer.evaluation||
         outer.open||!outer.args.length||outer.args.length>8)continue;
      const owner=outer.evaluation.ownerProtoId;
      if(!cache.has(owner))cache.set(owner,native(owner));
      const site=cache.get(owner);if(!site)continue;
      const sinkIndex=site.positions.get(outer.evaluation.pc),sink=sinkIndex===undefined?undefined:site.ops[sinkIndex];
      if(!sink||sinkIndex===undefined||sink.opcode!==Opcode.CALL||sink.b!==outer.args.length+1)continue;
      const line=lineAt(site.raw,sink.pc);if(line===undefined||line===0)continue;
      // Walk actual adjacent definitions backwards. An argument owned by
      // an earlier, immutable local need not consume a synthetic declaration
      // in the packet; its exact native MOVE is checked below.
      const staged=new Map<number,Statement>();
      let start=j-1;
      for(let q=outer.args.length-1;q>=0&&start>=0;q--){
        const expression=outer.args[q]!,ref=refs.get(expression),row=rows[start]!;
        if(!ref||ref.declaration!==row||row.kind!=="local"||row.names.length!==1||
           row.values.length!==1||row.debugDeclaration||row.definition?.debugName)continue;
        staged.set(q,row);start--;
      }
      if(!staged.size||start<0)continue;
      const callee=rows[start]!;
      if(callee.kind!=="local"||callee.names.length!==1||callee.values.length!==1||
         callee.definition?.prototypeId!==owner||callee.definition.debugName||callee.debugDeclaration)continue;
      const actual=callee.values[0]!,calleeRef=decls.get(callee);
      if(actual.kind!=="identifier"||!globals.has(actual.name)||refs.has(actual)||specials.has(actual.name)||
         !calleeRef||calleeRef.captured||calleeRef.writes.length||calleeRef.reads.length!==1||
         calleeRef.reads[0]!.node!==outer.callee||refs.get(outer.callee)!==calleeRef)continue;
      const getterIndex=site.positions.get(callee.definition.pc),getter=getterIndex===undefined?undefined:site.ops[getterIndex];
      if(!getter||getterIndex===undefined||getterIndex>=sinkIndex||sinkIndex-getterIndex>100||
         getter.a!==sink.a||getter.opcode!==Opcode.GETGLOBAL&&getter.opcode!==Opcode.GETIMPORT||
         lineAt(site.raw,getter.pc)!==line)continue;
      const entry=site.raw.constants[getter.constantIndex??-1];
      if(entry?.kind==="string"?entry.value!==actual.name:entry?.kind!=="import"||
         entry.path.length!==1||entry.path[0]!==actual.name)continue;
      const args:Expression[]=[],both=new Set<number>(),guardPcs=new Set<number>();
      const redone=new Map<Statement,string>();
      let prev=getterIndex,hasGuard=false,valid=!rows.slice(start,j+1).some(s=>occupied.has(s));
      for(let q=0;q<outer.args.length&&valid;q++){
        const read=outer.args[q]!,literal=unparen(read),register=sink.a+q+1;
        if(literal.kind==="literal"){
          const writes=site.ops.slice(getterIndex+1,sinkIndex).filter(op=>op.defs.includes(register));
          const load=writes[0];
          if(writes.length!==1||!load||lineAt(site.raw,load.pc)!==line||
             site.raw.locals.some(l=>l.register===register&&l.startPc<=sink.pc&&l.endPc>=load.pc)){
            valid=false;break;
          }
          const constant=site.raw.constants[load.constantIndex??-1];
          const value=load.opcode===Opcode.LOADNIL?null:
            load.opcode===Opcode.LOADN?load.d:
            load.opcode===Opcode.LOADB&&load.c===0?(load.b===1?true:load.b===0?false:undefined):
            (load.opcode===Opcode.LOADK||load.opcode===Opcode.LOADKX)&&constant?
              constant.kind==="nil"?null:"value" in constant?constant.value:undefined:undefined;
          if(value===undefined||!Object.is(value,literal.value)){valid=false;break;}
          args.push(read);continue;
        }
        const a=staged.get(q);
        if(!a){
          const own=refs.get(read),decl=own?.declaration;
          const def=decl?.kind==="local"?decl.definition:undefined;
          const table=decl?.kind==="local"&&decl.values.length===1&&decl.values[0]?.kind==="table"?
            decl.values[0].allocationSite:undefined;
          const r=def?.prototypeId===owner?def.register:table?.ownerProtoId===owner?table.register:undefined;
          const origin=def?.prototypeId===owner?def.pc:table?.ownerProtoId===owner?table.pc:undefined;
          const from=origin===undefined?undefined:site.positions.get(origin);
          const defs=site.ops.slice(getterIndex+1,sinkIndex).filter(op=>op.defs.includes(register)),move=defs[0];
          if(read.kind!=="identifier"||!own||own.captured||own.writes.length||
             decl?.kind!=="local"||decl.names.length!==1||r===undefined||from===undefined||from>=getterIndex||
             r>=sink.a||defs.length!==1||move?.opcode!==Opcode.MOVE||move.b!==r||
             lineAt(site.raw,move.pc)!==line||
             site.raw.locals.some(l=>l.register===register&&l.startPc<=sink.pc&&l.endPc>=move.pc)){
            valid=false;break;
          }
          args.push(read);continue;
        }
        const ref=decls.get(a);
        if(a.kind!=="local"||a.names.length!==1||a.values.length!==1||a.definition?.debugName||a.debugDeclaration||
           !ref||ref.captured||ref.scope!==b||refs.get(read)!==ref||
           !ref.reads.some(r=>r.node===read&&r.statement===s)){valid=false;break;}
        const expr=a.values[0]!,native=boolEvidence(expr);
        if(!native){
          // A single-result native call is also a possible staged argument.
          // The packet may not cross the unbounded VM top or a later write to
          // this slot. A final argument remains parenthesized as a scalar.
          const scalar=unparen(expr),origin=scalar.kind==="call"||scalar.kind==="method-call"?scalar.evaluation:undefined;
          const pc=origin?.ownerProtoId===owner?site.positions.get(origin.pc):undefined;
          const call=pc===undefined?undefined:site.ops[pc];
          if((scalar.kind!=="call"&&scalar.kind!=="method-call")||scalar.open||
             !call||pc===undefined||pc<=prev||pc>=sinkIndex||call.opcode!==Opcode.CALL||call.c!==2||call.a!==register||
             a.definition?.prototypeId!==owner||a.definition.pc!==origin?.pc||a.definition.register!==register||
             ref.writes.length||ref.reads.length!==1||
             site.raw.locals.some(l=>l.register===register&&l.startPc<=sink.pc&&l.endPc>=call.pc)||
             site.ops.slice(pc+1,sinkIndex).some(op=>op.defs.includes(register))){
            valid=false;break;
          }
          args.push(q===outer.args.length-1&&expr.kind!=="paren"?{kind:"paren",expression:expr}:expr);
          prev=pc;continue;
        }
        if(native.prototypeId!==owner||native.register!==undefined&&native.register!==register){valid=false;break;}
        const pc=site.positions.get(native.pc),branch=pc===undefined?undefined:site.ops[pc];
        if(!branch||pc===undefined||pc<=prev||pc+2>=sinkIndex||!compare.has(branch.opcode)){valid=false;break;}
        const one=site.ops[pc+1]!,two=site.ops[pc+2]!,after=site.ops[pc+3]!;
        if(one.opcode!==Opcode.LOADB||two.opcode!==Opcode.LOADB||one.a!==register||two.a!==register||
           one.b===two.b||branch.jumpTarget!==two.pc||one.jumpTarget!==after.pc||two.jumpTarget!==undefined||
           site.raw.locals.some(l=>l.register===register&&l.startPc<=sink.pc&&l.endPc>=branch.pc)||
           site.ops.slice(pc+3,sinkIndex).some(op=>op.defs.includes(register))){
          valid=false;break;
        }
        if(ref.writes.length){
          const first=ref.writes[0]!,at=index.get(first.statement);
          if(at===undefined||at<=j||first.scope!==b||first.declarationRoot||
             occupied.has(first.statement)||declare.has(first.statement)||redone.has(first.statement)||
             first.statement.kind!=="assign"||first.statement.targets.length!==1||first.statement.targets[0]!==first.node||
             first.statement.values.length!==1||ref.reads.some(r=>r.node!==read&&(index.get(r.statement)??-1)<=at)||
             ref.writes.some(r=>r.scope!==b||(index.get(r.statement)??-1)<at)){
            valid=false;break;
          }
          redone.set(first.statement,ref.name);
        }else if(ref.reads.length!==1){valid=false;break;}
        guardPcs.add(branch.pc);both.add(one.pc);both.add(two.pc);prev=pc+2;
        args.push(expr);hasGuard=true;
      }
      if(!valid||!hasGuard)continue;
      for(let q=getterIndex+1;q<sinkIndex;q++){
        const op=site.ops[q]!;
        if(lineAt(site.raw,op.pc)!==line||op.defs.includes(sink.a)||
           op.opcode===Opcode.CAPTURE||op.opcode===Opcode.COVERAGE||op.opcode===Opcode.CLOSEUPVALS||
           op.call?.argumentCount==="multret"||op.call?.resultCount==="multret"||
           site.incoming.get(op.pc)?.some(pc=>pc<getter.pc||pc>=op.pc)||
           op.jumpTarget!==undefined&&!guardPcs.has(op.pc)&&!both.has(op.pc)&&!isFastCall(op.opcode)){
          valid=false;break;
        }
      }
      if(!valid||site.incoming.get(sink.pc)?.some(pc=>pc<getter.pc||pc>=sink.pc))continue;
      replace.set(s,{kind:"expression-stmt",expression:{...outer,callee:actual,args}});
      for(const x of rows.slice(start,j)){remove.add(x);occupied.add(x);}
      occupied.add(s);
      for(const [x,name] of redone){declare.set(x,name);occupied.add(x);}
    }
    return remove.size?{...b,statements:rows.filter(s=>!remove.has(s)).map(s=>{
      if(s.kind==="assign"&&declare.has(s))return {kind:"local",names:[declare.get(s)!],values:s.values};
      return replace.get(s)??s;
    })}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
