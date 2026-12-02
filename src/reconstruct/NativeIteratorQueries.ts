import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {BuiltinFunction,Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Raw=DecodedInstruction;
type Loop=Extract<Statement,{kind:"generic-for"}>;
type Call=Extract<Expression,{kind:"call"}>;
const transparent=(e:Expression):Expression=>e.kind==="paren"?transparent(e.expression):e;
const banned=new Set(["getfenv","setfenv","debug","require","_G"]);
const supported=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,
  Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.CALL,Opcode.RETURN,Opcode.JUMP,Opcode.JUMPXEQKS,
  Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,Opcode.JUMPIFNOT,Opcode.FORGPREP,Opcode.FORGLOOP]);

/** Recover a native typed iterator query from its original inline region.
 * A source early RETURN becomes a jump to the common scalar output; the
 * native loop, exact typed comparisons and all effects must otherwise map
 * one-for-one. Generic __iter and __eq remain real operations. */
export function recoverNativeIteratorQueries(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false};
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(!globals.has("type")||globalWrites.has("type")||[...banned].some(n=>globals.has(n)))return none;
  const refs=new Map<Expression,LexicalBinding|null>(),writes=new Map<Expression,LexicalBinding|null>();
  const decls=new Map<Statement,LexicalBinding[]>(),names=new Map<string,number>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const d=b.declaration as Statement,list=decls.get(d)??[];list.push(b);decls.set(d,list);
    for(const r of b.reads)refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
    for(const w of b.writes)writes.set(w.node,writes.has(w.node)&&writes.get(w.node)!==b?null:b);
  }
  const sites=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const p=module.prototypes[id],raw=p&&normalizationSource(p);
    if(!p||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20_000)return;
    const positions=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const originals=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const entries=new Map<number,number[]>();
    for(const op of raw.instructions)if(op.jumpTarget!==undefined&&!isFastCall(op.opcode)){
      const list=entries.get(op.jumpTarget)??[];list.push(op.pc);entries.set(op.jumpTarget,list);
    }
    return {raw,positions,originals,entries};
  }
  function model(id:number){if(!sites.has(id))sites.set(id,evidence(id));return sites.get(id);}
  function typeTest(v:Expression){
    const e=transparent(v);
    if(e.kind!=="binary"||e.op!=="=="||e.right.kind!=="literal"||typeof e.right.value!=="string")return;
    const call=transparent(e.left);
    if(call.kind!=="call"||call.open||call.preserveBoundary||call.callee.kind!=="identifier"||
       call.callee.name!=="type"||refs.has(call.callee)||call.args.length!==1)return;
    const read=call.args[0]!,cell=read.kind==="identifier"?refs.get(read):undefined;
    if(!cell)return;
    return {call,read,cell,tag:e.right.value};
  }
  function observedGlobal(e:Expression){
    return e.kind==="identifier"&&!refs.has(e)&&globals.has(e.name)&&!globalWrites.has(e.name)&&!banned.has(e.name)?e.name:undefined;
  }
  function equal(e:Expression,a:LexicalBinding,b:LexicalBinding):boolean{
    e=transparent(e);
    return e.kind==="binary"&&e.op==="=="&&refs.get(e.left)===a&&refs.get(e.right)===b;
  }
  const zero=(s:Statement|undefined,value:boolean)=>s?.kind==="return"&&s.values.length===1&&
    s.values[0]?.kind==="literal"&&s.values[0].value===value;
  const assign=(s:Statement|undefined,b:LexicalBinding)=>{
    if(s?.kind==="assign"&&s.targets.length===1&&s.values.length===1&&writes.get(s.targets[0]!)===b)return s.values[0];
  };
  const sign=(p:Prototype,op:Raw):string=>{
    if(op.opcode===Opcode.GETIMPORT||op.opcode===Opcode.GETGLOBAL||op.opcode===Opcode.JUMPXEQKS){
      const k=p.constants[op.opcode===Opcode.JUMPXEQKS?(op.aux??0)&0xffffff:op.constantIndex??-1];
      return (op.opcode===Opcode.JUMPXEQKS?"jks:"+((op.aux??0)>>>31):"get:")+
        JSON.stringify(k?.kind==="string"?[k.value]:k?.kind==="import"?k.path:null);
    }
    if(isFastCall(op.opcode))return "fast:"+op.opcode+":"+op.a;
    if(op.opcode===Opcode.LOADB)return "bool:"+op.b+":"+Boolean(op.c);
    if(op.opcode===Opcode.CALL)return "call:"+op.b+":"+op.c;
    if(op.opcode===Opcode.FORGLOOP)return "loop:"+op.aux;
    return String(op.opcode);
  };
  const loopBinding=(loop:Loop,ordinal:number)=>decls.get(loop)?.find(b=>b.scope===loop.body&&b.declarationIndex===ordinal);
  function loopPosition(loop:Loop,list:LexicalBinding,needle:LexicalBinding){
    if(loop.iterators.length!==1||refs.get(loop.iterators[0]!)!==list||loop.names.length!==2||loop.body.statements.length!==1)return;
    const first=loop.body.statements[0]!;
    if(first.kind!=="if"||first.branches.length||first.alternate)return;
    const ordinal=[0,1].find(n=>{const cell=loopBinding(loop,n);return cell&&equal(first.test,cell,needle);});
    if(ordinal===undefined)return;
    return {ordinal,body:first.consequent.statements};
  }
  function hasEmptyStop(raw:Prototype,at:number,name:string):boolean{
    if(at<2||raw.instructions.filter(op=>op.opcode===Opcode.RETURN&&op.b===1).length!==1)return false;
    const read=raw.instructions[at-2]!,branch=raw.instructions[at-1]!,after=raw.instructions[at+1];
    const value=raw.constants[read.constantIndex??-1];
    return (read.opcode===Opcode.GETGLOBAL&&value?.kind==="string"&&value.value===name||
       read.opcode===Opcode.GETIMPORT&&value?.kind==="import"&&value.path.length===1&&value.path[0]===name)&&
       branch.opcode===Opcode.JUMPIFNOT&&branch.a===read.a&&branch.jumpTarget===after?.pc;
  }
  const base=model(module.mainProtoId);
  if(!base)return none;
  type Helper={fn:Fn;id:number;raw:Prototype;ordinal:number;primary:string;secondary:string;firstCall:number;root:number;stop?:string;empty:number};
  const helpers:Helper[]=[];
  for(const [n,fn] of ast.body.statements.entries()){
    if(fn.kind!=="function-decl"||!fn.local||fn.isVararg||fn.params.length!==2||names.get(fn.name)!==1||
       fn.creationSite?.ownerProtoId!==module.mainProtoId||fn.body.statements.length!==2)continue;
    const own=decls.get(fn)??[],bound=own.find(b=>b.scope===ast.body);
    const arg=own.find(b=>b.scope===fn.body&&b.declarationIndex===0),want=own.find(b=>b.scope===fn.body&&b.declarationIndex===1);
    if(!bound||bound.writes.length||!arg||!want||[arg,want].some(b=>b.captured||b.writes.length))continue;
    const [head,tail]=fn.body.statements;
    if(head?.kind!=="if"||head.branches.length!==1||head.alternate||!zero(tail,false))continue;
    const first=typeTest(head.test),second=typeTest(head.branches[0]!.test);
    const [inside,rest]=head.consequent.statements,alt=head.branches[0]!.body.statements;
    const [maybeStop]=alt,secondaryExit=alt.at(-1);
    const stop=alt.length===2&&maybeStop?.kind==="if"&&!maybeStop.branches.length&&!maybeStop.alternate&&
      maybeStop.consequent.statements.length===1&&maybeStop.consequent.statements[0]?.kind==="return"&&
      !maybeStop.consequent.statements[0].values.length?observedGlobal(maybeStop.test):undefined;
    if(!first||!second||first.cell!==arg||second.cell!==arg||first.tag===second.tag||
       head.consequent.statements.length!==2||inside?.kind!=="generic-for"||!zero(rest,false)||
       alt.length!==(stop?2:1)||secondaryExit?.kind!=="return"||secondaryExit.values.length!==1||
       !equal(secondaryExit.values[0]!,arg,want))continue;
    const lexical=loopPosition(inside,arg,want);
    if(!lexical||lexical.body.length!==1||!zero(lexical.body[0],true))continue;
    const creation=base.positions.get(base.originals.get(fn.creationSite.pc)??-1),op=creation===undefined?undefined:base.raw.instructions[creation];
    if(!op)continue;
    const k=base.raw.constants[op.d],id=op.opcode===Opcode.NEWCLOSURE?base.raw.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const ev=id===undefined?undefined:model(id);
    if(id===undefined||!ev||ev.raw.numUpvalues||ev.raw.numParams!==2||ev.raw.instructions.length>60)continue;
    const raw=ev.raw,firstCall=raw.instructions.findIndex(i=>i.opcode===Opcode.CALL);
    const empty=raw.instructions.findIndex(i=>i.opcode===Opcode.RETURN&&i.b===1);
    if(stop?!hasEmptyStop(raw,empty,stop):empty!==-1)continue;
    if(firstCall<0||raw.instructions.at(-1)?.opcode!==Opcode.RETURN||
       raw.instructions.filter(i=>i.opcode===Opcode.CALL).length!==2||
       raw.instructions.filter(i=>i.opcode===Opcode.FORGLOOP).length!==1||
       raw.instructions.some(i=>!supported.has(i.opcode)&&!isFastCall(i.opcode)||
         i.opcode===Opcode.RETURN&&i.b!==2&&i!==raw.instructions[empty]))continue;
    helpers.push({fn,id,raw,ordinal:lexical.ordinal,primary:first.tag,secondary:second.tag,firstCall,root:n,stop,empty});
  }
  if(!helpers.length)return none;
  let fuel=70_000,edits=0;
  const root=new Map<object,number|null>();
  for(const [i,s] of ast.body.statements.entries()){
    const pending:unknown[]=[s],seen=new Set<object>();
    while(pending.length){const v=pending.pop();if(!v||typeof v!=="object"||seen.has(v))continue;
      if(--fuel<0)return none;seen.add(v);root.set(v,root.has(v)&&root.get(v)!==i?null:i);pending.push(...Object.values(v));}
  }
  function packet(h:Helper,first:Call,second:Call):Call["nativeInlineIteratorQuery"]|false{
    if(!first.evaluation||first.evaluation.ownerProtoId!==second.evaluation?.ownerProtoId||
       first.evaluation.ownerProtoId===h.id)return false;
    const b=model(first.evaluation.ownerProtoId);if(!b)return false;
    const i=b.positions.get(b.originals.get(first.evaluation.pc)??-1);
    const j=b.positions.get(b.originals.get(second.evaluation.pc)??-1);
    if(i===undefined||j===undefined)return false;
    const a=h.raw.instructions,raw=b.raw.instructions,start=i-h.firstCall,more=h.empty>=0?1:0;
    const mapIndex=(k:number)=>start+k+(more&&k>h.empty?1:0);
    const end=start+a.length-1+more;
    if(start<0||end>=raw.length)return false;
    if(mapIndex(a.map(op=>op.opcode).lastIndexOf(Opcode.CALL))!==j)return false;
    const home=new Map(a.map((op,k)=>[op.pc,k])),exit=raw[end]!.pc,entry=raw[start]!.pc;
    const result=raw[end-1]!.a;
    for(let k=0;k<a.length-1;k++){
      const x=a[k]!,y=raw[mapIndex(k)]!;
      if(lineAt(h.raw,x.pc)!==lineAt(b.raw,y.pc)||
         k>0&&b.entries.get(y.pc)?.some(source=>source<entry||source>=exit))return false;
      if(x.opcode===Opcode.RETURN){
        if(k===h.empty){
          const jump=raw[mapIndex(k)+1],before=raw[mapIndex(k)-1],lookup=raw[mapIndex(k)-2];
          if(y.opcode!==Opcode.LOADNIL||y.a!==result||jump?.opcode!==Opcode.JUMP||jump.jumpTarget!==exit||
             lineAt(h.raw,x.pc)!==lineAt(b.raw,jump.pc)||!lookup||before?.a!==lookup.a||
             b.entries.get(jump.pc)?.length)return false;
        }else{
          const value=raw[mapIndex(k)-1];
          if(y.opcode!==Opcode.JUMP||y.jumpTarget!==exit||!value||value.opcode!==Opcode.LOADB||value.a!==result)return false;
        }
      }else{
        if(x.opcode!==y.opcode||sign(h.raw,x)!==sign(b.raw,y))return false;
        if(x.jumpTarget!==undefined){
          const target=home.get(x.jumpTarget);
          if(target===undefined||target>=a.length-1||y.jumpTarget!==raw[mapIndex(target)]!.pc)return false;
        }
      }
    }
    const f=a.flatMap((op,k)=>op.opcode===Opcode.FASTCALL1&&op.a===BuiltinFunction.TYPE?[k]:[]);
    const prep=a.findIndex(op=>op.opcode===Opcode.FORGPREP),last=a.findIndex(op=>op.opcode===Opcode.FORGLOOP);
    const item=a.findIndex((op,k)=>k>prep&&k<last&&op.opcode===Opcode.JUMPIFNOTEQ);
    const fallback=a.findIndex((op,k)=>k>last&&op.opcode===Opcode.JUMPIFEQ);
    if(f.length!==2||prep<3||item<0||fallback<0||h.empty>=0&&(h.empty-2<=f[1]!||h.empty>=fallback)||
       a[f[0]!]!.b!==0||a[f[1]!]!.b!==0||a[fallback]!.a!==0||a[fallback]!.aux!==1||
       a[item]!.a!==a[prep]!.a+3+h.ordinal||a[item]!.aux!==1)return false;
    const input=raw[mapIndex(f[0]!)]!.b,needle=raw[mapIndex(item)]!.aux;
    const loop=raw[mapIndex(prep)]!.a,copy=raw[mapIndex(prep-3)]!;
    if(needle===undefined||input===needle||result===input||result===needle||
       raw[mapIndex(f[1]!)]!.b!==input||copy.opcode!==Opcode.MOVE||copy.a!==loop||copy.b!==input||
       raw[mapIndex(prep-2)]!.opcode!==Opcode.LOADNIL||raw[mapIndex(prep-2)]!.a!==loop+1||
       raw[mapIndex(prep-1)]!.opcode!==Opcode.LOADNIL||raw[mapIndex(prep-1)]!.a!==loop+2||
       raw[mapIndex(last)]!.a!==loop||raw[mapIndex(item)]!.a!==loop+3+h.ordinal||
       raw[mapIndex(fallback)]!.a!==input||raw[mapIndex(fallback)]!.aux!==needle||
       h.empty>=0&&[input,needle,result].includes(raw[mapIndex(h.empty)-2]!.a)||
       raw.slice(start,end).some(op=>op.opcode===Opcode.LOADB&&op.a!==result))return false;
    return a.at(-2)?.opcode===Opcode.LOADB&&raw[end-1]!.opcode===Opcode.LOADB&&raw[end-1]!.b===0&&
      {ownerProtoId:first.evaluation.ownerProtoId,helperProtoId:h.id,firstPc:entry,endPc:exit};
  }
  function projections(h:Helper,first:Call,left:LexicalBinding,right:LexicalBinding,guard:Statement,out:Statement[]):Expression[]|undefined{
    const owner=first.evaluation?.ownerProtoId,modelled=owner===undefined?undefined:model(owner);
    const i=modelled&&first.evaluation?modelled.positions.get(modelled.originals.get(first.evaluation.pc)??-1):undefined;
    if(!modelled||i===undefined)return;
    const start=i-h.firstCall,ops=modelled.raw.instructions;
    if(start<2)return;
    const a=ops[start-2]!,b=ops[start-1]!,c=ops[start]!;
    const lookup=h.raw.instructions.findIndex(op=>op.opcode===Opcode.JUMPIFNOTEQ);
    if(lookup<0||a.opcode!==Opcode.GETTABLEKS||b.opcode!==Opcode.GETTABLEKS||
       modelled.entries.has(b.pc)||modelled.entries.has(c.pc)||a.a!==c.b||b.a!==ops[start+lookup]!.aux)return;
    const nodes=new Set<object>(),pending:unknown[]=[guard];
    while(pending.length){
      const v=pending.pop();
      if(!v||typeof v!=="object"||nodes.has(v))continue;
      if(nodes.size>256)return;
      nodes.add(v);pending.push(...Object.values(v));
    }
    if([left,right].some(slot=>slot.reads.some(r=>!nodes.has(r.statement))))return;
    const l=left.declaration,r=right.declaration;
    if(l.kind!=="local"||r.kind!=="local")return;
    let values:Expression[],count:number;
    if(l===r&&l===out.at(-1)&&l.names.length===2&&l.values.length===2&&
       left.declarationIndex===0&&right.declarationIndex===1){
      values=l.values;count=1;
    }else if(l===out.at(-2)&&r===out.at(-1)&&l.names.length===1&&r.names.length===1&&
             l.values.length===1&&r.values.length===1){
      values=[l.values[0]!,r.values[0]!];count=2;
    }else return;
    const match=(v:Expression,op:Raw)=>{
      const k=modelled.raw.constants[op.constantIndex??-1];
      return v.kind==="property"&&k?.kind==="string"&&k.value===v.name;
    };
    if(!match(values[0]!,a)||!match(values[1]!,b))return;
    out.length-=count;return values;
  }
  function consume(row:Statement|undefined,b:LexicalBinding,call:Call):Statement|undefined{
    if(!row||b.reads.length!==1||b.reads[0]!.statement!==row)return;
    const actual=b.reads[0]!.node;
    const replace=(test:Expression):Expression|undefined=>{
      if(test===actual)return call;
      if(test.kind==="unary"&&test.op==="not"&&test.argument===actual)return {...test,argument:call};
      return;
    };
    if(row.kind==="if"){
      const test=replace(row.test);
      if(test)return {...row,test};
      return;
    }
    if((row.kind!=="return"&&row.kind!=="assign")||row.values.length!==1||
       row.kind==="assign"&&(row.targets.length!==1||row.targets[0]?.kind!=="identifier"))return;
    const v=row.values[0]!;
    if(v.kind!=="if-expr")return;
    const test=replace(v.test);
    if(test)return {...row,values:[{...v,test}]};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const pre=b.statements[i]!,guard=b.statements[i+1],where=root.get(guard??pre),bound=decls.get(pre)?.[0];
      if(edits>=24||pre.kind!=="local"||pre.names.length!==1||pre.values.length||!bound||bound.captured||
         !guard||guard.kind!=="if"||guard.branches.length||!guard.alternate||
         guard.consequent.statements.length!==2||guard.alternate.statements.length!==1||
         where===undefined||where===null){out.push(pre);continue;}
      const first=typeTest(guard.test),[reset,loop]=guard.consequent.statements,alt=assign(guard.alternate.statements[0],bound);
      if(!first||first.cell.captured||first.cell.writes.length||reset===undefined||loop?.kind!=="generic-for"||
         assign(reset,bound)?.kind!=="literal"||(assign(reset,bound) as {value?:unknown}).value!==false||
         alt?.kind!=="binary"||alt.op!=="and"){out.push(pre);continue;}
      const second=typeTest(alt.left),secondary=transparent(alt.right);
      const stop=secondary.kind==="if-expr"&&!secondary.branches.length&&secondary.consequent.kind==="literal"&&
        secondary.consequent.value===null?observedGlobal(secondary.test):undefined;
      const eq=stop&&secondary.kind==="if-expr"?transparent(secondary.alternate):secondary;
      const other=eq.kind==="binary"&&eq.op==="=="&&refs.get(eq.left)===first.cell?refs.get(eq.right):undefined;
      if(!second||second.cell!==first.cell||!other||other.captured||other.writes.length||other===first.cell||
         eq.kind!=="binary"){out.push(pre);continue;}
      const iter=loopPosition(loop,first.cell,other);
      if(!iter||iter.body.length!==2||iter.body[1]?.kind!=="break"||
         assign(iter.body[0],bound)?.kind!=="literal"||(assign(iter.body[0],bound) as {value?:unknown}).value!==true||
         bound.writes.length!==3){out.push(pre);continue;}
      const matches=helpers.filter(h=>where>h.root&&h.ordinal===iter.ordinal&&h.primary===first.tag&&
        h.secondary===second.tag&&h.stop===stop&&packet(h,first.call,second.call));
      if(matches.length!==1){out.push(pre);continue;}
      const h=matches[0]!;
      const args=projections(h,first.call,first.cell,other,guard,out)??[first.read,eq.right];
      const restored:Call={kind:"call",callee:ident(h.fn.name),args,open:false,nativeInlineIteratorQuery:packet(h,first.call,second.call)||undefined};
      const next=consume(b.statements[i+2],bound,restored);
      if(next){out.push(next);i+=2;}else{out.push({...pre,values:[restored]});i++;}
      edits++;
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return edits?{ast:{...ast,body},requiresOptimization2:true}:none;
}
