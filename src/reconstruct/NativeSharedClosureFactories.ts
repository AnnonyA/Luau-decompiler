import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type FunctionExpression,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {CaptureInfo} from "../decode/DecodedInstruction.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type Site = NonNullable<FunctionExpression["creationSite"]>;
type Packet={p:Prototype; pc:number; dst:number; child:number; caps:CaptureInfo[]; index:number};
type Factory={
  name:string; owner:Packet; worker:Packet; result:FunctionExpression;
  params:readonly string[]; formalBindings:Map<number,LexicalBinding>;
  guard?:{param:number;message:string};
};
type Prelude = readonly [Statement|undefined,Statement|undefined];

function walkObjects(root:unknown,visit:(node:object)=>void):void{
  const seen=new Set<object>();
  function walk(node:unknown):void{
    if(!node||typeof node!=="object"||seen.has(node))return;
    seen.add(node);visit(node);
    for(const child of Object.values(node))walk(child);
  }
  walk(root);
}

/** When an inline packet constructs the very same native worker, recover the
 * factory call only if every slot reads the matching lexical value or cell.
 * The factory returns before the worker is invoked, including under pcall. */
export function restoreNativeSharedClosureFactories(ast:Chunk,raw:BytecodeModule,layout:BytecodeModule):void{
  if(raw.typesVersion<2)return;
  const duplicates=new Set<number>(), seen=new Set<number>();
  for(const p of raw.prototypes)for(const op of p.instructions){
    const child=op.opcode===Opcode.NEWCLOSURE?p.childProtoIds[op.d]:undefined;
    if(child===undefined||!raw.prototypes[child]?.numUpvalues)continue;
    if(seen.has(child))duplicates.add(child);else seen.add(child);
  }
  if(!duplicates.size)return;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["getfenv","setfenv"].some(n=>globals.has(n)))return;
  const ownerOf=new Map<Expression,LexicalBinding|null>();
  const byDecl=new Map<object,LexicalBinding[]>();
  const byName=new Map<string,LexicalBinding[]>();
  for(const b of bindings){
    for(const r of [...b.reads,...b.writes]){
      if(ownerOf.has(r.node)&&ownerOf.get(r.node)!==b)ownerOf.set(r.node,null);
      else ownerOf.set(r.node,b);
    }
    const d=byDecl.get(b.declaration), n=byName.get(b.name);
    if(d)d.push(b);else byDecl.set(b.declaration,[b]);
    if(n)n.push(b);else byName.set(b.name,[b]);
  }
  const index=new Map<number,Map<number,number>>();
  function packet(site:Site|undefined):Packet|undefined{
    if(!site)return;
    const p=raw.prototypes[site.ownerProtoId], q=layout.prototypes[site.ownerProtoId];
    if(!p||!q||p.instructions.length>4096)return;
    const id=site.ownerProtoId;let ops=index.get(id);
    if(!ops){ops=new Map(q.instructions.map(i=>[i.pc,i.originalPc??i.pc]));index.set(id,ops);}
    const k=p.instructions.findIndex(i=>i.pc===ops.get(site.pc)), op=p.instructions[k];
    if(!op||(op.opcode!==Opcode.NEWCLOSURE&&op.opcode!==Opcode.DUPCLOSURE))return;
    const constant=p.constants[op.constantIndex??-1];
    const child=op.opcode===Opcode.NEWCLOSURE?p.childProtoIds[op.d]:constant?.kind==="closure"?constant.protoId:undefined;
    if(child===undefined)return;
    const n=raw.prototypes[child]?.numUpvalues;
    if(n===undefined||n>12||k+1+n>p.instructions.length)return;
    const caps=p.instructions.slice(k+1,k+1+n).map(i=>i.capture);
    if(caps.some(c=>!c))return;
    const end=p.instructions[k+n]!.pc;
    if(p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>op.pc&&i.jumpTarget<=end))return;
    return {p,dst:op.a,pc:op.pc,child,caps:caps as CaptureInfo[],index:k};
  }
  const slots=new WeakMap<FunctionExpression,Map<number,LexicalBinding|null>>();
  function slotMap(fn:FunctionExpression,child:number){
    let m=slots.get(fn);
    if(m)return m;
    m=new Map();
    const found=m;
    walkObjects(fn.body,node=>{
      const e=node as Expression;
      if(e.kind!=="identifier"||e.nativeUpvalueSlot?.prototypeId!==child)return;
      const slot=e.nativeUpvalueSlot.slot, b=ownerOf.get(e)??null;
      if(found.has(slot)&&found.get(slot)!==b)found.set(slot,null);
      else found.set(slot,b);
    });
    slots.set(fn,found);
    return found;
  }
  function nativeAssert(packet:Packet):{source:number;message:string}|undefined{
    if(packet.index<7)return;
    const p=packet.p, k=packet.index;
    const [test,no,yes,fast,text,lookup,call]=p.instructions.slice(k-7,k);
    if(!test||test.opcode!==Opcode.JUMPXEQKNIL||((test.aux??0)>>>31)!==1||
       no?.opcode!==Opcode.LOADB||no.b!==0||no.c!==1||
       yes?.opcode!==Opcode.LOADB||yes.a!==no.a||yes.b!==1||yes.c!==0||test.jumpTarget!==yes.pc||
       fast?.opcode!==Opcode.FASTCALL2K||fast.a!==1||fast.b!==yes.a||fast.jumpTarget!==packet.pc||
       text?.opcode!==Opcode.LOADK||lookup?.opcode!==Opcode.GETIMPORT||
       call?.opcode!==Opcode.CALL||call.a!==lookup.a||call.b!==3||call.c!==1||
       yes.a!==lookup.a+1||text.a!==lookup.a+2||
       p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>test.pc&&i.jumpTarget<=packet.pc&&
         (i.pc<test.pc||i.pc>=packet.pc)))return;
    const m=p.constants[text.constantIndex??-1], callee=p.constants[lookup.constantIndex??-1];
    if(m?.kind!=="string"||fast.aux!==text.constantIndex||
       callee?.kind!=="import"||callee.path.length!==1||callee.path[0]!=="assert")return;
    return {source:test.a,message:m.value};
  }
  function assertedValue(prelude:Prelude,message:string):LexicalBinding|undefined{
    const [check,guard]=prelude;
    if(check?.kind!=="local"||check.names.length!==1||check.values.length!==1||
       guard?.kind!=="expression-stmt"||guard.expression.kind!=="call")return;
    const test=check.values[0], call=guard.expression;
    if(test?.kind!=="binary"||test.op!=="~="||test.left.kind!=="identifier"||test.right.kind!=="literal"||
       test.right.value!==null||call.callee.kind!=="identifier"||call.callee.name!=="assert"||ownerOf.has(call.callee)||
       call.args.length!==2||call.args[0]?.kind!=="identifier"||call.args[1]?.kind!=="literal"||call.args[1].value!==message)return;
    const local=byDecl.get(check)?.[0];
    if(!local||local.writes.length||local.reads.length!==1||local.reads[0]!.node!==call.args[0])return;
    return ownerOf.get(test.left)??undefined;
  }
  function establish(s:Statement):Factory|undefined{
    if(s.kind!=="function-decl"||!s.local||s.isVararg||s.params.length<1||s.params.length>4||
       (![1,3].includes(s.body.statements.length))||byName.get(s.name)?.length!==1||
       byDecl.get(s)?.find(b=>b.declarationIndex===undefined)?.writes.length)return;
    const ret=s.body.statements.at(-1);
    if(ret?.kind!=="return"||ret.values.length!==1||ret.values[0]?.kind!=="function-expr")return;
    const result=ret.values[0], owner=packet(s.creationSite), worker=packet(result.creationSite);
    if(!owner||!worker||!duplicates.has(worker.child)||worker.p.id!==owner.child||
       worker.p.numParams!==s.params.length||worker.p.isVararg||
       worker.p.instructions[worker.index]?.opcode!==Opcode.NEWCLOSURE||
       worker.p.instructions.length!==worker.index+2+worker.caps.length||
       worker.caps.some(c=>c.type!==CaptureType.UPVAL&&(c.type!==CaptureType.VAL||c.source>=s.params.length)))return;
    const r=worker.p.instructions.at(-1);
    if(r?.opcode!==Opcode.RETURN||r.a!==worker.dst||r.b!==2)return;
    const formalBindings=new Map<number,LexicalBinding>();
    for(const b of byDecl.get(s)??[])if(b.declarationIndex!==undefined&&b.scope===s.body)
      formalBindings.set(b.declarationIndex,b);
    if(formalBindings.size!==s.params.length)return;
    let guard:Factory["guard"];
    if(s.body.statements.length===3){
      if(worker.index!==7||globalWrites.has("assert"))return;
      const check=nativeAssert(worker);
      if(!check||check.source>=s.params.length||
         assertedValue([s.body.statements[0],s.body.statements[1]],check.message)!==formalBindings.get(check.source))return;
      guard={param:check.source,message:check.message};
    }else if(worker.index!==0)return;
    return {name:s.name,owner,worker,result,params:s.params,formalBindings,guard};
  }
  function reify(fn:FunctionExpression,available:readonly Factory[],scope:readonly Block[],prefix?:Prelude):Expression|undefined{
    const made=packet(fn.creationSite);
    if(!made||!duplicates.has(made.child)||made.p.instructions[made.index]!.opcode!==Opcode.NEWCLOSURE||
       made.caps.some(c=>c.type!==CaptureType.UPVAL&&c.source===made.dst))return;
    const candidateSlots=slotMap(fn,made.child), hits:Expression[]=[];
    for(const f of available){
      if(f.worker.child!==made.child||f.worker.p.id===made.p.id||f.worker.caps.length!==made.caps.length||
         Boolean(f.guard)!==Boolean(prefix))continue;
      const slots=slotMap(f.result,f.worker.child), args=new Map<number,LexicalBinding>();
      const match=f.worker.caps.every((c,i)=>{
        const a=made.caps[i]!, b=candidateSlots.get(i), original=slots.get(i);
        if(!b||!original||!scope.includes(b.scope))return false;
        // An argument must still be the same lexical binding at construction.
        // Decline repeated spellings in any active block to avoid rebinding.
        if(byName.get(b.name)?.some(other=>other!==b&&scope.includes(other.scope)))return false;
        if(c.type===CaptureType.VAL){
          if(a.type!==CaptureType.VAL||original!==f.formalBindings.get(c.source)||
             (args.has(c.source)&&args.get(c.source)!==b))return false;
          args.set(c.source,b);return true;
        }
        if(c.type!==CaptureType.UPVAL||b!==original)return false;
        const prior=f.owner.caps[c.source];
        if(!prior)return false;
        if(f.owner.p.id===made.p.id) return prior.type===a.type&&prior.source===a.source;
        // A cell read through another closure must remain an upvalue there.
        // A stack-slot VAL copy is safe only if the named binding is immutable.
        return a.type===CaptureType.UPVAL || (a.type===CaptureType.VAL&&!b.writes.length);
      });
      if(!match||args.size!==f.params.length)continue;
      if(f.guard&&prefix){
        const test=nativeAssert(made), b=args.get(f.guard.param);
        if(!test||test.message!==f.guard.message||assertedValue(prefix,f.guard.message)!==b||
           !made.caps.some((cap,i)=>f.worker.caps[i]?.type===CaptureType.VAL&&
             f.worker.caps[i]?.source===f.guard!.param&&cap.source===test.source))continue;
      }
      hits.push({kind:"call",callee:ident(f.name),args:f.params.map((_,i)=>ident(args.get(i)!.name)),open:false});
    }
    return hits.length===1?hits[0]:undefined;
  }
  const visited=new Set<object>();
  function walk(node:unknown,available:readonly Factory[],scope:readonly Block[]):unknown{
    if(!node||typeof node!=="object"||visited.has(node))return node;
    visited.add(node);
    if((node as {kind?:string}).kind==="block"){
      const b=node as Block, nextScope=[...scope,b], visible=[...available];
      for(let i=0;i<b.statements.length;i++){
        const s=b.statements[i]!;
        const value=s.kind==="local"&&s.names.length===1&&s.values.length===1?s.values[0]:undefined;
        if(i>=2&&value?.kind==="function-expr"&&visible.some(f=>f.guard)){
          const proved=reify(value,visible,nextScope,[b.statements[i-2],b.statements[i-1]]);
          if(proved&&s.kind==="local"){
            s.values[0]=proved;b.statements.splice(i-2,2);i-=2;
          }
        }
        walk(s,visible,nextScope);
        const f=establish(s);if(f)visible.push(f);
      }
      return b;
    }
    if((node as {kind?:string}).kind==="function-expr"&&available.length){
      const result=reify(node as FunctionExpression,available,scope);if(result)return result;
    }
    for(const [key,child] of Object.entries(node)){
      const next=walk(child,available,scope);
      if(next!==child)(node as Record<string,unknown>)[key]=next;
    }
    return node;
  }
  walk(ast.body,[],[]);
}
