import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Method=Extract<Expression,{kind:"method-call"}>;
type Literal=Extract<Expression,{kind:"literal"}>;
const unparen=(e:Expression):Expression=>e.kind==="paren"?unparen(e.expression):e;
const literalEqual=(a:Expression,b:Expression)=>a.kind==="literal"&&b.kind==="literal"&&Object.is(a.value,b.value);

/** One native equality guard and one fixed-result method. Preserve the
 * native receiver once, lookup order, exact constants and the scalar result
 * in both exits. A physically open method or return is not this pattern. */
export function recoverNativeScalarMethodGuards(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false};
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G","require","debug"].some(x=>globals.has(x)))return none;
  const refs=new Map<object,LexicalBinding|null>(),byDecl=new Map<object,LexicalBinding[]>(),counts=new Map<string,number>();
  for(const b of bindings){
    counts.set(b.name,(counts.get(b.name)??0)+1);
    const locals=byDecl.get(b.declaration)??[];locals.push(b);byDecl.set(b.declaration,locals);
    for(const r of b.reads)refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  function makeModel(id:number){
    const p=module.prototypes[id],raw=p&&normalizationSource(p);
    if(!p||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20_000)return;
    const map=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const site=new Map(raw.instructions.map((i,n)=>[i.pc,n]));
    const destinations=new Map<number,number[]>();
    for(const i of raw.instructions)if(i.jumpTarget!==undefined){
      const sources=destinations.get(i.jumpTarget)??[];sources.push(i.pc);destinations.set(i.jumpTarget,sources);
    }
    return {raw,map,site,destinations};
  }
  const cache=new Map<number,ReturnType<typeof makeModel>>();
  const model=(id:number)=>{if(!cache.has(id))cache.set(id,makeModel(id));return cache.get(id);};
  const root=model(module.mainProtoId);
  if(!root)return none;
  function helperId(f:Fn){
    if(f.creationSite?.ownerProtoId!==module.mainProtoId)return;
    const pc=root!.map.get(f.creationSite.pc),at=root!.site.get(pc??-1);
    if(at===undefined)return;
    const op=root!.raw.instructions[at]!,k=root!.raw.constants[op.d];
    return op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:
      op.opcode===Opcode.NEWCLOSURE?root!.raw.childProtoIds[op.d]:undefined;
  }
  function shape(test:Expression,yes:Expression,no:Expression){
    const out=unparen(no);
    if(test.kind!=="binary"||test.op!=="=="||test.left.kind!=="identifier"||
       test.right.kind!=="literal"||typeof test.right.value!=="string"||
       yes.kind!=="literal"||typeof yes.value!=="string"||out.kind!=="method-call"||
       out.object.kind!=="identifier"||out.open||out.args.length>3||
       out.args.some(a=>a.kind!=="literal"||typeof a.value!=="string"))return;
    const slot=refs.get(test.left);
    if(!slot||slot!==refs.get(out.object))return;
    return {slot,read:test.left,tag:test.right,yes,out};
  }
  function helperShape(f:Fn){
    const [x,y]=f.body.statements;
    if(!y&&x?.kind==="return"&&x.values.length===1){
      const value=x.values[0]!;
      if(value.kind==="if-expr"&&!value.branches.length)return shape(value.test,value.consequent,value.alternate);
    }
    if(x?.kind!=="if"||x.branches.length||x.consequent.statements.length!==1||
       x.alternate&&x.alternate.statements.length!==1||f.body.statements.length>2)return;
    const a=x.consequent.statements[0],b=x.alternate?.statements[0]??y;
    if(a?.kind==="return"&&a.values.length===1&&b?.kind==="return"&&b.values.length===1)return shape(x.test,a.values[0]!,b.values[0]!);
  }
  type Shape=NonNullable<ReturnType<typeof shape>>;
  function literalAt(p:Prototype,i:Prototype["instructions"][number],v:Literal){
    const c=p.constants[i.constantIndex??-1];
    return (i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)&&c?.kind==="string"&&c.value===v.value;
  }
  function packet(p:Prototype,start:number,s:Shape,nativeHelper:boolean,modelled:NonNullable<ReturnType<typeof model>>){
    const ops=p.instructions,first=ops[start],value=ops[start+1],early=ops[start+2],argc=s.out.args.length;
    const methodAt=start+3+argc,callAt=methodAt+1;
    const meth=ops[methodAt],call=ops[callAt],k=meth&&p.constants[meth.constantIndex??-1],tag=first&&p.constants[first.constantIndex??-1];
    if(!first||!value||!early||!meth||!call||first.opcode!==Opcode.JUMPXEQKS||
       (first.aux??0)>>>31!==1||tag?.kind!=="string"||tag.value!==s.tag.value||
       first.jumpTarget!==ops[start+3]?.pc||!literalAt(p,value,s.yes)||
       meth.opcode!==Opcode.NAMECALL||meth.b!==first.a||k?.kind!=="string"||k.value!==s.out.name||
       call.opcode!==Opcode.CALL||call.a!==meth.a||call.b!==argc+2||call.c!==2||
       !s.out.args.every((arg,n)=>ops[start+3+n]!.a===meth.a+2+n&&literalAt(p,ops[start+3+n]!,arg as Literal)))return;
    if(meth.a===meth.b)return;
    const next=ops[callAt+1],copied=next?.opcode===Opcode.MOVE&&next.b===call.a&&next.a===value.a;
    const following=ops[callAt+(copied?2:1)];
    if(!following||(copied?next.a:call.a)!==value.a)return;
    const last=callAt+(copied?1:0);
    if(nativeHelper){
      if(first.a!==0||start!==0||following!==ops.at(-1)||early.opcode!==Opcode.RETURN||
         early.b!==2||early.a!==value.a||following.opcode!==Opcode.RETURN||following.a!==value.a||following.b!==2)return;
    }else if(early.opcode===Opcode.JUMP){
      if(early.jumpTarget!==following.pc)return;
    }else if(early.opcode!==Opcode.RETURN||early.b!==2||early.a!==value.a||
       following.opcode!==Opcode.RETURN||following.a!==value.a||following.b!==2)return;
    for(let i=start+1;i<=last;i++)if(modelled.destinations.get(ops[i]!.pc)?.some(pc=>pc<first.pc||pc>ops[last]!.pc))return;
    return {callAt,firstPc:first.pc,endPc:following.pc,lines:[first,value,early,...ops.slice(start+3,callAt+1)].map(op=>lineAt(p,op.pc)),
      layout:[first.opcode,value.opcode,...ops.slice(start+3,callAt+1).map(op=>op.opcode)]};
  }
  const specs=ast.body.statements.flatMap((f,at)=>{
    if(f.kind!=="function-decl"||!f.local||f.params.length!==1||f.isVararg||counts.get(f.name)!==1)return [];
    const b=byDecl.get(f)?.find(b=>b.scope===ast.body);
    const s=helperShape(f),id=helperId(f),m=id===undefined?undefined:model(id);
    if(!b||b.writes.length||!s||!m||m.raw.numParams!==1||m.raw.numUpvalues||m.raw.isVararg||
       s.slot.declaration!==f||s.slot.scope!==f.body||s.slot.captured||s.slot.writes.length)return [];
    const seal=packet(m.raw,0,s,true,m);
    return seal&&id!==undefined?[{f,s,id,at,seal}]:[];
  });
  if(!specs.length)return none;
  const outer=new Map<object,number|null>();
  let fuel=65_000;
  for(const [i,s] of ast.body.statements.entries()){
    const seen=new Set<object>(),todo:unknown[]=[s];
    while(todo.length){const x=todo.pop();if(!x||typeof x!=="object"||seen.has(x))continue;
      if(--fuel<0)return none;
      seen.add(x);outer.set(x,outer.has(x)&&outer.get(x)!==i?null:i);todo.push(...Object.values(x));
    }
  }
  let changed=0;
  const b=rewriteBlocks(ast.body,body=>{
    const rows:Statement[]=[];
    for(const row of body.statements){
      if(changed>=40||(row.kind!=="assign"&&row.kind!=="local"&&row.kind!=="return")||row.values.length!==1||
         row.kind==="assign"&&(row.targets.length!==1||row.targets[0]?.kind!=="identifier")||
         row.kind==="local"&&row.names.length!==1){rows.push(row);continue;}
      const initial=row.values[0]!,e=unparen(initial);
      const s=e.kind==="if-expr"&&!e.branches.length?shape(e.test,e.consequent,e.alternate):undefined;
      const call=s?.out.evaluation,index=outer.get(e);
      if(!s||!call||index===undefined||index===null||s.slot.captured){rows.push(row);continue;}
      const m=model(call.ownerProtoId),i=m?.site.get(m.map.get(call.pc)??-1);
      if(!m||i===undefined||i<4){rows.push(row);continue;}
      const site=packet(m.raw,i-4-s.out.args.length,s,false,m);
      if(!site||site.callAt!==i){rows.push(row);continue;}
      const variants=specs.filter(h=>h.at<index&&h.id!==call.ownerProtoId&&
         h.s.out.name===s.out.name&&h.s.out.args.length===s.out.args.length&&
         literalEqual(h.s.tag,s.tag)&&literalEqual(h.s.yes,s.yes)&&h.s.out.args.every((arg,i)=>literalEqual(arg,s.out.args[i]!))&&
         h.seal.lines.length===site.lines.length&&h.seal.lines.every((line,i)=>!!line&&line===site.lines[i])&&
         h.seal.layout.every((op,i)=>op===site.layout[i]));
      if(variants.length!==1){rows.push(row);continue;}
      const h=variants[0]!,previous=rows.at(-1);
      let argument:Expression=s.read;
      if(previous?.kind==="local"&&previous===s.slot.declaration&&previous.names.length===1&&previous.values.length===1&&
         s.slot.writes.length===0&&s.slot.reads.length===2&&s.slot.reads.every(r=>r.statement===row)&&
         previous.values[0]?.kind==="property"){
        argument=previous.values[0];rows.pop();
      }
      const restored:Expression={kind:"call",callee:ident(h.f.name),args:[argument],open:false,
        nativeRestoredScalarGuard:{ownerProtoId:call.ownerProtoId,helperProtoId:h.id,firstPc:site.firstPc,endPc:site.endPc}};
      rows.push({...row,values:[row.kind==="return"?{kind:"paren",expression:restored}:restored]});changed++;
    }
    return rows.length!==body.statements.length||rows.some((row,i)=>row!==body.statements[i])?{...body,statements:rows}:body;
  });
  return changed?{ast:{...ast,body:b},requiresOptimization2:true}:none;
}
