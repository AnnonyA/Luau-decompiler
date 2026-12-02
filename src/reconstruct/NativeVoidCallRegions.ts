import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {mapStatementBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Call=Extract<Expression,{kind:"call"}>;
type Fn=Extract<Statement,{kind:"function-decl"}>;
const extract=(s:Statement):Call|undefined=>s.kind==="expression-stmt"&&s.expression.kind==="call"?s.expression:undefined;
const strip=(e:Expression):Expression=>e.kind==="paren"?strip(e.expression):e;
const noEnv=new Set(["debug","getfenv","setfenv","require","_G"]);
const allowedOps=new Set([Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETUPVAL,Opcode.MOVE,Opcode.LOADNIL,
  Opcode.LOADN,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,Opcode.GETTABLEKS,Opcode.CALL,Opcode.RETURN]);

/** Recognize a short retained function that only performs an ordered
 * sequence of direct calls, optionally preserving the first scalar result. Line evidence
 * narrows the search; exact argument ownership and native CALL packets
 * certify the complete effect sequence. Recompilation must retain O2
 * inlining, otherwise even the extra activation could be observed. */
export function recoverNativeVoidCallRegions(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false};
  const normal=module.prototypes[module.mainProtoId];
  if(!normal)return none;
  const raw=normalizationSource(normal);
  if(!raw.lineInfo||raw.maxStackSize>90||normal.code.length>25_000)return none;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if([...noEnv].some(name=>globals.has(name))||rewriteRegisterCount(bindings,ast.body)>104)return none;
  const refs=new Map<Expression,LexicalBinding|null>(),blocks=new Map<Statement,LexicalBinding[]>();
  const nameCount=new Map<string,number>();
  for(const binding of bindings){
    nameCount.set(binding.name,(nameCount.get(binding.name)??0)+1);
    const key=binding.declaration as Statement,values=blocks.get(key)??[];
    values.push(binding);blocks.set(key,values);
    for(const ref of binding.reads)refs.set(ref.node,refs.has(ref.node)&&refs.get(ref.node)!==binding?null:binding);
  }
  const rawIndex=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
  const mapped=new Map(normal.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const incoming=new Map<number,number[]>();
  for(const op of raw.instructions)if(op.jumpTarget!==undefined&&!isFastCall(op.opcode)){
    const a=incoming.get(op.jumpTarget)??[];a.push(op.pc);incoming.set(op.jumpTarget,a);
  }
  let fuel=40_000;
  function globalPath(e:Expression):readonly string[]|undefined{
    const path:string[]=[];
    e=strip(e);
    while(e.kind==="property"){
      path.unshift(e.name);e=strip(e.object);
      if(path.length>2)return;
    }
    if(e.kind!=="identifier"||refs.has(e)||!globals.has(e.name)||globalWrites.has(e.name)||noEnv.has(e.name))return;
    return [e.name,...path];
  }
  const byPc=new WeakMap<Prototype,Map<number,Prototype["instructions"][number]>>();
  function instruction(proto:Prototype,pc:number){
    if(!byPc.has(proto))byPc.set(proto,new Map(proto.instructions.map(op=>[op.pc,op])));
    return byPc.get(proto)!.get(pc);
  }
  interface Site {opc:number;line:number;a:number;b:number;c:number}
  function sourceSite(call:Call,norm:Prototype,original:Prototype):Site|undefined{
    if(call.evaluation?.ownerProtoId!==norm.id)return;
    const pc=call.evaluation.pc;
    const normalized=instruction(norm,pc);
    if(!normalized)return;
    const rawPc=normalized.originalPc??normalized.pc,source=instruction(original,rawPc);
    const line=lineAt(original,rawPc);
    return source?.opcode===Opcode.CALL&&line?{opc:rawPc,line,a:source.a,b:source.b,c:source.c}:undefined;
  }
  interface Pattern {name:string;proto:Prototype;original:Prototype;params:Map<LexicalBinding,number>;calls:Call[];result:boolean;captures:Set<LexicalBinding>}
  function candidate(fn:Fn):Pattern|undefined{
    if(!fn.local||fn.isVararg||fn.params.length>3||fn.creationSite?.ownerProtoId!==raw!.id||
       nameCount.get(fn.name)!==1)return;
    const binds=blocks.get(fn)??[],owner=binds.find(b=>b.scope===ast.body);
    if(!owner||owner.writes.length||owner.captured)return;
    const ix=rawIndex.get(mapped.get(fn.creationSite.pc)??-1),op=ix===undefined?undefined:raw!.instructions[ix];
    if(!op)return;
    const k=raw!.constants[op.d];
    const child=op.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const proto=module.prototypes[child??-1],original=proto&&normalizationSource(proto);
    if(!proto||!original?.lineInfo||original.numParams!==fn.params.length||original.isVararg||original.maxStackSize>12||
       original.instructions.length>22||original.instructions.some(op=>!allowedOps.has(op.opcode)&&!isFastCall(op.opcode))||
       original.instructions.some(op=>op.jumpTarget!==undefined&&!isFastCall(op.opcode)))return;
    const ret=original.instructions.at(-1)!,last=fn.body.statements.at(-1),result=ret.b===2;
    if(ret.opcode!==Opcode.RETURN||ret.b!==1&&!result)return;
    const rows=last?.kind==="return"?fn.body.statements.slice(0,-1):fn.body.statements;
    if(rows.length<2||rows.length>3)return;
    if(result){
      const first=rows[0],binding=first&&blocks.get(first)?.[0];
      if(first?.kind!=="local"||first.names.length!==1||first.values.length!==1||!binding||
         binding.captured||binding.writes.length||binding.reads.length!==1||
         last?.kind!=="return"||last.values.length!==1||refs.get(last.values[0]!)!==binding)return;
    }else if(last?.kind==="return"&&last.values.length)return;
    const params=new Map(binds.filter(b=>b.scope===fn.body&&b.declarationIndex!==undefined)
      .map(b=>[b,b.declarationIndex!]));
    if(params.size!==fn.params.length||[...params.keys()].some(binding=>binding.writes.length))return;
    const captures=new Set<LexicalBinding>();
    const inspect=(e:Expression,level=0):boolean=>{
      if(--fuel<0||level>10)return false;
      e=strip(e);
      if(e.kind==="literal")return typeof e.value!=="bigint";
      if(e.kind==="identifier"){
        const b=refs.get(e);
        if(!b)return false;
        if(!params.has(b)){
          if(b.scope!==ast.body||b.writes.length||!b.captured)return false;
          captures.add(b);
        }
        return true;
      }
      return e.kind==="call"&&!e.preserveBoundary&&!!globalPath(e.callee)&&
        !!sourceSite(e,proto,original)&&e.args.every(arg=>inspect(arg,level+1));
    };
    const calls:Call[]=[];
    for(const [i,row] of rows.entries()){
      const storesResult=result&&i===0;
      const first=storesResult&&row.kind==="local"?strip(row.values[0]!):undefined;
      const call=storesResult?first?.kind==="call"?first:undefined:extract(row);
      const site=call&&sourceSite(call,proto,original);
      if(!call||site?.c!==(storesResult?2:1)||!inspect(call))return;
      if(storesResult&&ret.a!==site.a)return;
      if(calls.length){
        const earlier=sourceSite(calls.at(-1)!,proto,original)!;
        if(earlier.line===site.line||earlier.opc>=site.opc)return;
      }
      calls.push(call);
    }
    if(captures.size!==original.numUpvalues)return;
    return {name:fn.name,proto,original,params,calls,captures,result};
  }
  // Compare operations that can touch the environment or call user/host
  // code. Pure constant loads, moves and matching captured reads can move
  // registers during inlining, but must not conceal new effects.
  function effectWalk(p:Prototype,ops:Prototype["instructions"]):string[]|undefined{
    const result:string[]=[];
    for(const op of ops){
      if(op.opcode===Opcode.CALL)result.push("call:"+op.b+":"+op.c);
      else if(isFastCall(op.opcode))result.push("fast:"+op.a);
      else if(op.opcode===Opcode.GETIMPORT||op.opcode===Opcode.GETGLOBAL||op.opcode===Opcode.GETTABLEKS){
        const k=p.constants[op.constantIndex??-1];
        if(!k||k.kind!=="import"&&k.kind!=="string")return;
        result.push(op.opcode+":"+JSON.stringify(k.kind==="import"?k.path:k.value));
      }
    }
    return result;
  }
  function sameInput(a:Expression,b:Expression):boolean{
    return a.kind==="literal"&&b.kind==="literal"&&Object.is(a.value,b.value)||
      a.kind==="identifier"&&b.kind==="identifier"&&refs.get(a)===refs.get(b)&&!!refs.get(a);
  }
  interface Proof {args:Map<number,Expression>;nativeCalls:number[]}
  function match(p:Expression,v:Expression,c:Pattern,proof:Proof,depth=0):boolean{
    if(--fuel<0||depth>12)return false;
    p=strip(p);v=strip(v);
    if(p.kind==="literal")return v.kind==="literal"&&Object.is(p.value,v.value);
    if(p.kind==="identifier"){
      const target=refs.get(p);
      if(!target)return false;
      const bound=c.params.get(target);
      if(bound===undefined)return v.kind==="identifier"&&refs.get(v)===target;
      if(v.kind!=="literal"&&v.kind!=="identifier")return false;
      if(v.kind==="identifier"){
        const b=refs.get(v);
        if(!b||b.writes.length||b.captured)return false;
      }
      const prior=proof.args.get(bound);
      if(prior)return sameInput(prior,v);
      proof.args.set(bound,v);return true;
    }
    if(p.kind!=="call"||v.kind!=="call"||p.open!==v.open||v.preserveBoundary||p.args.length!==v.args.length)return false;
    const left=globalPath(p.callee),right=globalPath(v.callee);
    if(!left||!right||left.length!==right.length||left.some((name,index)=>name!==right[index]))return false;
    const a=sourceSite(p,c.proto,c.original),b=sourceSite(v,normal!,raw!);
    if(!a||!b||a.b!==b.b||a.c!==b.c||a.line!==b.line)return false;
    if(!p.args.every((arg,index)=>match(arg,v.args[index]!,c,proof,depth+1))||
       (proof.nativeCalls.at(-1)??-1)>=b.opc)return false;
    proof.nativeCalls.push(b.opc);
    return true;
  }
  let edits=0;
  function rewrite(block:Block,inherited:readonly Pattern[],topLevel=false):Block{
    const rows=block.statements,output:Statement[]=[],available=[...inherited];
    const nested=(s:Statement)=>s.kind==="function-decl"?s:mapStatementBlocks(s,body=>rewrite(body,available));
    for(let i=0;i<rows.length;i++){
      const s=rows[i]!;
      if(topLevel&&s.kind==="function-decl"){
        const h=candidate(s);if(h)available.push(h);
      }
      const val=s.kind==="local"&&s.names.length===1&&s.values.length===1?strip(s.values[0]!):undefined;
      if(edits>=24||fuel<0||s.kind!=="expression-stmt"&&val?.kind!=="call"){output.push(nested(s));continue;}
      let selected:{c:Pattern;args:Expression[]}|undefined,ambiguous=false;
      for(const h of available){
        if(h.result!== (val?.kind==="call"))continue;
        const proof:Proof={args:new Map(),nativeCalls:[]};
        if(i+h.calls.length>rows.length||!h.calls.every((call,index)=>{
          const actual=h.result&&index===0?val?.kind==="call"?val:undefined:extract(rows[i+index]!);
          return !!actual&&match(call,actual,h,proof);
        })||proof.args.size!==h.params.size)continue;
        const sorted=[...proof.nativeCalls].sort((a,b)=>a-b);
        const lo=rawIndex.get(sorted[0]!),hi=rawIndex.get(sorted.at(-1)!);
        if(lo===undefined||hi===undefined||hi-lo>40||new Set(sorted).size!==sorted.length)continue;
        const lines=new Set(h.original.instructions.flatMap(op=>{
          const n=lineAt(h.original,op.pc);return n===undefined?[]:[n];
        }));
        let start=lo;
        // The first witnessed call may have GETIMPORT/arguments directly
        // before it. Include the uninterrupted packet of original body lines.
        while(start>0&&hi-start<40&&lines.has(lineAt(raw,raw.instructions[start-1]!.pc)??-1))start--;
        const packet=raw.instructions.slice(start,hi+1);
        if(packet.some((op,index)=>!allowedOps.has(op.opcode)&&!isFastCall(op.opcode)||op.opcode===Opcode.RETURN||
         index>0&&incoming.has(op.pc)||op.opcode===Opcode.CALL&&!proof.nativeCalls.includes(op.pc)||
         !lines.has(lineAt(raw,op.pc)??-1)))continue;
        const originalEffects=effectWalk(h.original,h.original.instructions),actualEffects=effectWalk(raw,packet);
        if(!originalEffects||!actualEffects||originalEffects.length!==actualEffects.length||
           originalEffects.some((effect,k)=>effect!==actualEffects[k]))continue;
        if(selected){ambiguous=true;break;}
        selected={c:h,args:Array.from({length:h.params.size},(_,j)=>proof.args.get(j)!)};
      }
      if(ambiguous||!selected){output.push(nested(s));continue;}
      const restored:Call={kind:"call",callee:ident(selected.c.name),args:selected.args,open:false};
      if(selected.c.result&&s.kind==="local")output.push({...s,values:[restored]});
      else output.push({kind:"expression-stmt",expression:restored});
      i+=selected.c.calls.length-1;edits++;
    }
    return rows.length===output.length&&rows.every((s,i)=>s===output[i])?block:{...block,statements:output};
  }
  const body=rewrite(ast.body,[],true);
  return edits?{ast:{...ast,body},requiresOptimization2:true}:none;
}
