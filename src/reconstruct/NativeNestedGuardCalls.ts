import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {mapChildExpressions,rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Guard=Extract<Statement,{kind:"if"}>;
type Call=Extract<Expression,{kind:"call"}>;
const transparent=(e:Expression):Expression=>e.kind==="paren"?transparent(e.expression):e;
const never=new Set(["getfenv","setfenv","debug","require","_G"]);
const binary=new Set(["and","or","==","~=","<","<=",">",">=",".."]);
const branches=new Set([Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFLT,Opcode.JUMPIFLE,
  Opcode.JUMPIFNOTLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,
  Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
const inert=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.NOT]);

/** Recover a retained void guard helper even inside another function.
 * Both expressions are unified lexically, and the full original native
 * conditional CALL packet must witness the helper's source lines,
 * exact ordered global effects and fixed result arities. */
export function recoverNativeNestedGuardCalls(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false};
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if([...never].some(k=>globals.has(k)))return none;
  const refs=new Map<Expression,LexicalBinding|null>(),decls=new Map<Statement,LexicalBinding[]>();
  const names=new Map<string,number>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const d=b.declaration as Statement,list=decls.get(d)??[];
    list.push(b);decls.set(d,list);
    for(const ref of b.reads)refs.set(ref.node,refs.has(ref.node)&&refs.get(ref.node)!==b?null:b);
  }
  const root=new Map<object,number|null>();
  let steps=0;
  for(const [n,s] of ast.body.statements.entries()){
    const stack:unknown[]=[s],seen=new Set<object>();
    while(stack.length){
      const v=stack.pop();
      if(!v||typeof v!=="object"||seen.has(v))continue;
      if(++steps>90_000)return none;
      seen.add(v);root.set(v,root.has(v)&&root.get(v)!==n?null:n);
      stack.push(...Object.values(v));
    }
  }
  const protoCache=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const norm=module.prototypes[id],raw=norm&&normalizationSource(norm);
    if(!norm||!raw?.lineInfo||raw.instructions.length>20_000||raw.feedback.length)return;
    const position=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const original=new Map(norm.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const incoming=new Map<number,number[]>();
    for(const op of raw.instructions)if(op.jumpTarget!==undefined&&!isFastCall(op.opcode)){
      const rows=incoming.get(op.jumpTarget)??[];rows.push(op.pc);incoming.set(op.jumpTarget,rows);
    }
    return {raw,position,original,incoming};
  }
  function model(id:number){if(!protoCache.has(id))protoCache.set(id,evidence(id));return protoCache.get(id);}
  function callSite(e:Call,owner:number){
    const site=e.evaluation,m=site?.ownerProtoId===owner?model(owner):undefined;
    const i=m&&site?m.position.get(m.original.get(site.pc)??-1):undefined;
    const op=i===undefined?undefined:m?.raw.instructions[i];
    return m&&i!==undefined&&op?.opcode===Opcode.CALL&&op.b!==0&&op.c!==0?
      {i,op,line:lineAt(m.raw,op.pc)}:undefined;
  }
  function effects(p:Prototype,lo:number,hi:number):string[]|undefined{
    const list:string[]=[];
    for(let i=lo;i<=hi;i++){
      const op=p.instructions[i]!;
      if(op.opcode===Opcode.CALL){if(op.b===0||op.c===0)return;list.push("call:"+op.b+":"+op.c);}
      else if(isFastCall(op.opcode)){list.push("fast:"+op.a);}
      else if(op.opcode===Opcode.GETGLOBAL||op.opcode===Opcode.GETIMPORT){
        const k=p.constants[op.constantIndex??-1];
        if(k?.kind!=="string"&&k?.kind!=="import")return;
        list.push("lookup:"+JSON.stringify(k.kind==="string"?[k.value]:k.path));
      }else if(op.opcode===Opcode.CONCAT)list.push("concat:"+(op.c-op.b));
      else if(!branches.has(op.opcode)&&!inert.has(op.opcode))return;
    }
    return list;
  }
  function simple(s:Statement):s is Guard{
    return s.kind==="if"&&!s.branches.length&&!s.alternate&&s.consequent.statements.length<=5&&
      s.consequent.statements.at(-1)?.kind==="expression-stmt";
  }
  function operation(s:Guard):Expression|undefined{
    const rows=s.consequent.statements,last=rows.at(-1);
    if(last?.kind!=="expression-stmt")return;
    const edits=new Map<Expression,Expression>();
    const apply=(e:Expression):Expression=>edits.get(e)??mapChildExpressions(e,apply);
    for(const local of rows.slice(0,-1)){
      const b=decls.get(local)?.[0];
      if(local.kind!=="local"||local.names.length!==1||local.values.length!==1||local.definition?.debugName||
         local.debugDeclaration||!b||b.scope!==s.consequent||b.captured||b.writes.length||b.reads.length!==1||
         b.reads[0]!.declarationRoot||b.reads[0]!.scope!==s.consequent)return;
      const value=transparent(local.values[0]!);
      if(value.kind!=="identifier"&&value.kind!=="call")return;
      edits.set(b.reads[0]!.node,apply(local.values[0]!));
    }
    return edits.size?apply(last.expression):last.expression;
  }
  type Helper={fn:Fn;id:number;guard:Guard;params:Map<LexicalBinding,number>;effects:string[];lines:Set<number>};
  const helpers:Helper[]=[];
  const main=model(module.mainProtoId);
  if(!main)return none;
  for(const fn of ast.body.statements){
    if(fn.kind!=="function-decl"||!fn.local||fn.isVararg||!fn.params.length||fn.params.length>4||
       names.get(fn.name)!==1||fn.creationSite?.ownerProtoId!==module.mainProtoId||
       fn.body.statements.length!==1||!simple(fn.body.statements[0]!))continue;
    const own=decls.get(fn)??[],def=own.find(b=>b.scope===ast.body);
    if(!def||def.writes.length)continue;
    const creation=main.position.get(main.original.get(fn.creationSite.pc)??-1);
    const op=creation===undefined?undefined:main.raw.instructions[creation];
    if(!op)continue;
    const k=main.raw.constants[op.d];
    const child=op.opcode===Opcode.NEWCLOSURE?main.raw.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const raw=child===undefined?undefined:model(child)?.raw;
    if(!raw||child===undefined||raw.numUpvalues||raw.numParams!==fn.params.length||raw.instructions.length>60)continue;
    const end=raw.instructions.at(-1);
    if(end?.opcode!==Opcode.RETURN||end.b!==1)continue;
    const p=effects(raw,0,raw.instructions.length-2);
    const params=new Map(own.filter(b=>b.scope===fn.body&&b.declarationIndex!==undefined&&!b.captured&&!b.writes.length)
      .map(b=>[b,b.declarationIndex!]));
    if(!p||params.size!==fn.params.length)continue;
    const lines=new Set(raw.instructions.slice(0,-1).flatMap(op=>{const l=lineAt(raw,op.pc);return l?[l]:[];}));
    if(!lines.size)continue;
    helpers.push({fn,id:child,guard:fn.body.statements[0]!,params,effects:p,lines});
  }
  if(!helpers.length)return none;
  let fuel=60_000,edits=0;
  const equivalentInput=(a:Expression,b:Expression)=>a.kind==="literal"&&b.kind==="literal"&&Object.is(a.value,b.value)||
    a.kind==="identifier"&&b.kind==="identifier"&&refs.get(a)&&refs.get(a)===refs.get(b);
  function match(h:Helper,actual:Guard):{args:Expression[];region:NonNullable<Call["nativeGuardRegion"]>}|undefined{
    const where=root.get(actual);
    if(where===undefined||where===null||where<=(root.get(h.fn)??Infinity))return;
    const params=new Map<number,Expression>(),calls:Array<{original:Call;actual:Call}>=[];
    function unify(p:Expression,a:Expression,depth=0):boolean{
      if(--fuel<0||depth>22)return false;
      p=transparent(p);a=transparent(a);
      if(p.kind==="literal")return a.kind==="literal"&&Object.is(p.value,a.value);
      if(p.kind==="identifier"){
        const b=refs.get(p),i=b?h.params.get(b):undefined;
        if(i===undefined)return false;
        if(a.kind==="identifier"){
          const actual=refs.get(a);
          // The region contains no lexical assignments. An unescaped
          // caller cell can be written before or after it, but no
          // effect inside the guard can mutate that cell.
          if(!actual||actual.captured)return false;
        }else if(a.kind!=="literal")return false;
        const previous=params.get(i);
        if(previous&&!equivalentInput(previous,a))return false;
        params.set(i,a);return true;
      }
      if(p.kind==="unary")return p.op==="not"&&a.kind==="unary"&&a.op===p.op&&unify(p.argument,a.argument,depth+1);
      if(p.kind==="binary")return a.kind==="binary"&&a.op===p.op&&binary.has(p.op)&&
        unify(p.left,a.left,depth+1)&&unify(p.right,a.right,depth+1);
      if(p.kind!=="call"||a.kind!=="call"||p.open||a.open||p.preserveBoundary||a.preserveBoundary||
         p.callee.kind!=="identifier"||a.callee.kind!=="identifier"||p.callee.name!==a.callee.name||
         !globals.has(p.callee.name)||globalWrites.has(p.callee.name)||refs.has(p.callee)||refs.has(a.callee)||
         p.args.length!==a.args.length||!p.args.every((e,i)=>unify(e,a.args[i]!,depth+1)))return false;
      calls.push({original:p,actual:a});return true;
    }
    const originalEffect=operation(h.guard),actualEffect=operation(actual);
    if(!originalEffect||!actualEffect||!unify(h.guard.test,actual.test)||!unify(originalEffect,actualEffect)||
       params.size!==h.params.size||!calls.length)return;
    const id=calls[0]!.actual.evaluation?.ownerProtoId;
    if(id===undefined||id===h.id)return;
    const candidate=model(id);
    if(!candidate)return;
    let after=-1;const hits=new Set<number>();
    for(const {original,actual} of calls){
      const a=callSite(original,h.id),b=callSite(actual,id);
      if(!a||!b||a.line===undefined||a.line!==b.line||a.op.b!==b.op.b||a.op.c!==b.op.c||b.i<=after)return;
      after=b.i;hits.add(b.i);
    }
    let start=Math.min(...hits);
    const ops=candidate.raw.instructions;
    while(start>0&&after-start<80&&ops[start-1]!.opcode!==Opcode.CALL&&
       h.lines.has(lineAt(candidate.raw,ops[start-1]!.pc)??-1))start--;
    const low=ops[start]!.pc,high=ops[after]!.pc+ops[after]!.width;
    for(let i=start;i<=after;i++){
      const op=ops[i]!;
      if(!h.lines.has(lineAt(candidate.raw,op.pc)??-1)||op.opcode===Opcode.CALL&&!hits.has(i)||
         i!==start&&candidate.incoming.get(op.pc)?.some(pc=>pc<low||pc>=high)||
         !isFastCall(op.opcode)&&op.jumpTarget!==undefined&&(op.jumpTarget<=op.pc||op.jumpTarget>high))return;
    }
    const observed=effects(candidate.raw,start,after);
    if(!observed||observed.length!==h.effects.length||observed.some((x,i)=>x!==h.effects[i]))return;
    return {args:Array.from({length:h.params.size},(_,i)=>params.get(i)!),
      region:{ownerProtoId:id,helperProtoId:h.id,firstPc:low,endPc:high}};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements.map(row=>{
      if(edits>=48||fuel<=0||!simple(row))return row;
      const fits=helpers.flatMap(h=>{const result=match(h,row);return result?[{h,...result}]:[];});
      if(fits.length!==1)return row;
      const {h,args,region}=fits[0]!;edits++;
      return {kind:"expression-stmt",expression:{kind:"call",callee:ident(h.fn.name),args,open:false,nativeGuardRegion:region}} satisfies Statement;
    });
    return rows.every((row,i)=>row===b.statements[i])?b:{...b,statements:rows};
  });
  return edits?{ast:{...ast,body},requiresOptimization2:true}:none;
}
