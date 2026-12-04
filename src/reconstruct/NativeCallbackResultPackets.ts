import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type LocalDeclaration,type Statement} from "../ast/Ast.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type Method = Extract<Expression,{kind:"method-call"}>;
type Fn = Extract<Expression,{kind:"function-expr"}>;
type Packet = {owner:number; child:number; fallback:string; constant:string; method:string; seed:number;
  tableHash:number; tableArray:number; receiver:number; state:number; table:number; start:number; orPc:number};

const scalar = (s:Statement|undefined): LocalDeclaration|undefined =>
  s?.kind==="local"&&s.names.length===1&&s.values.length===1 ? s : undefined;
const named = (e:Expression|undefined,n:string):boolean => e?.kind==="identifier"&&e.name===n;
const constant = (p:Prototype,i:DecodedInstruction):string|undefined => {
  const k=p.constants[i.constantIndex??-1];
  return k?.kind==="string" ? k.value : undefined;
};
const method = (s:Statement|undefined): Method|undefined =>
  s?.kind==="expression-stmt"&&s.expression.kind==="method-call"&&s.expression.args.length===2&&
  !s.expression.open ? s.expression : undefined;
const callback = (m:Method): Fn|undefined => m.args[1]?.kind==="function-expr" ? m.args[1] : undefined;

/** Inlined callbacks with a native mutable counter and a fresh result table can
 * reuse the original factory. Match the entire effect packet, not the method
 * or function name. The callback still receives its own REF cell and table. */
export function restoreNativeCallbackResultPackets(ast:Chunk,raw:BytecodeModule,layout:BytecodeModule):void {
  if(raw.typesVersion<2||!ast.body.statements.some(s=>s.kind==="function-decl"&&s.local&&
    !s.isVararg&&s.params.length===1&&s.body.statements.length===5))return;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["debug","getfenv","setfenv"].some(n=>globals.has(n)))return;
  const byDecl=new Map<object,typeof bindings>();
  for(const b of bindings){
    const all=byDecl.get(b.declaration);
    if(all)all.push(b);else byDecl.set(b.declaration,[b]);
  }
  const physical=(id:number,pc:number):number|undefined=>{
    const i=layout.prototypes[id]?.instructions.find(op=>op.pc===pc);
    return i?.originalPc??i?.pc;
  };
  function packet(m:Method,inline:boolean):Packet|undefined {
    const cb=callback(m), site=cb?.creationSite, call=m.evaluation;
    if(!site||!call||site.ownerProtoId!==call.ownerProtoId)return;
    const p=raw.prototypes[site.ownerProtoId];
    if(!p||p.instructions.length>4096)return;
    const at=p.instructions.findIndex(op=>op.pc===physical(p.id,site.pc));
    const start=at-4-(inline?1:0);
    if(start<0||(!inline&&start!==0))return;
    const [or,newTable,seed,value,make,ref,val,lookup,invoke,...tail]=p.instructions.slice(at-4,at+8);
    if(!or||!newTable||!seed||!value||!make||!ref||!val||!lookup||!invoke||
       or.opcode!==Opcode.ORK||or.a!==or.b||newTable.opcode!==Opcode.NEWTABLE||
       seed.opcode!==Opcode.LOADN||value.opcode!==Opcode.LOADK||make.opcode!==Opcode.NEWCLOSURE||
       ref.capture?.type!==CaptureType.REF||ref.capture.source!==seed.a||
       val.capture?.type!==CaptureType.VAL||val.capture.source!==newTable.a||
       lookup.opcode!==Opcode.NAMECALL||lookup.b!==or.a||value.a!==lookup.a+2||
       make.a!==lookup.a+3||invoke.opcode!==Opcode.CALL||invoke.a!==lookup.a||
       invoke.b!==4||invoke.c!==1||invoke.pc!==physical(p.id,call.pc)||
       new Set([or.a,newTable.a,seed.a,lookup.a,lookup.a+1,value.a,make.a]).size!==7)return;
    const child=p.childProtoIds[make.d], fallback=constant(p,or), literal=constant(p,value), key=constant(p,lookup);
    const worker=child===undefined?undefined:raw.prototypes[child];
    const workerOps=new Set([Opcode.GETUPVAL,Opcode.SETUPVAL,Opcode.ADDK,Opcode.MOVE,Opcode.SETTABLE,Opcode.RETURN]);
    if(child===undefined||worker?.numUpvalues!==2||worker.instructions.some(i=>!workerOps.has(i.opcode))||
       fallback===undefined||literal===undefined||key!==m.name||
       m.args[0]?.kind!=="literal"||m.args[0].value!==literal)return;
    let finish:number;
    if(inline){
      const move=p.instructions[start], [out,afterMove]=tail;
      const close=out?.opcode===Opcode.CLOSEUPVALS?out:afterMove;
      if(move?.opcode!==Opcode.MOVE||move.a!==or.a||
         (out!==close&&(out?.opcode!==Opcode.MOVE||out.b!==newTable.a||out.a===seed.a))||
         close?.opcode!==Opcode.CLOSEUPVALS||close.a!==seed.a)return;
      // CLOSEUPVALS must not also end another live cell's lifetime. This
      // straight packet proof refuses preceding high cells or loop re-entry.
      if(p.instructions.slice(0,start).some(i=>i.capture?.type===CaptureType.REF&&i.capture.source>=seed.a)||
         p.instructions.some(i=>i.pc>=move.pc&&i.jumpTarget!==undefined&&i.jumpTarget<=move.pc))return;
      finish=close.pc;
    }else{
      const [close,ret]=tail;
      if(or.a!==0||close?.opcode!==Opcode.CLOSEUPVALS||close.a!==seed.a||
         ret?.opcode!==Opcode.RETURN||ret.a!==newTable.a||ret.b!==2||p.instructions.at(-1)!==ret)return;
      finish=ret.pc;
    }
    const first=p.instructions[start]!.pc;
    if(p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>first&&i.jumpTarget<=finish))return;
    return {owner:p.id,child,fallback,constant:literal,method:key,seed:seed.d,tableHash:newTable.b,tableArray:newTable.aux??0,
      receiver:or.a,state:seed.a,table:newTable.a,start:first,orPc:or.pc};
  }
  const equal=(a:Packet,b:Packet):boolean=>a.child===b.child&&a.fallback===b.fallback&&
    a.constant===b.constant&&a.method===b.method&&a.seed===b.seed&&a.tableHash===b.tableHash&&a.tableArray===b.tableArray;
  const factories:Array<{name:string;native:Packet}>=[];
  function localPair(first:Statement|undefined,second:Statement|undefined,native:Packet) {
    const a=scalar(first),b=scalar(second);
    if(!a||!b||a.names[0]===b.names[0])return;
    const state=[a,b].find(s=>s.values[0]?.kind==="literal"&&Object.is(s.values[0].value,native.seed));
    const table=[a,b].find(s=>s.values[0]?.kind==="table"&&!s.values[0].fields.length&&
      s.values[0].nativeTableSite?.register===native.table);
    if(!state||!table||state===table)return;
    return {state,table};
  }
  function transform(b:Block) {
    const ss=b.statements;
    for(let at=3;at<ss.length;at++){
      const m=method(ss[at]);if(!m)continue;
      const data=packet(m,true),cb=callback(m);if(!data||!cb)continue;
      const hits=factories.filter(f=>equal(f.native,data));
      if(hits.length!==1)continue;
      const second=ss[at-3], pair=localPair(ss[at-2],ss[at-1],data);
      if(!pair)continue;
      const first=scalar(ss[at-4]);
      const explicitMove=first?.definition?.pc===data.start&&first.definition.register===data.receiver&&
        first.definition.prototypeId===m.evaluation?.ownerProtoId;
      const stripped=scalar(second);
      const strippedRhs=stripped?.values[0];
      const collapsed=!explicitMove&&strippedRhs?.kind==="binary"&&strippedRhs.op==="or"&&
        stripped?.definition?.pc===data.orPc&&stripped.definition.register===data.receiver&&
        stripped.definition.prototypeId===m.evaluation?.ownerProtoId;
      const init=collapsed?stripped:first;
      if(!init||(!collapsed&&init.definition&&(init.definition.pc!==data.start||
         init.definition.register!==data.receiver||init.definition.prototypeId!==m.evaluation?.ownerProtoId)))continue;
      const name=init.names[0]!;
      const rhs=collapsed?strippedRhs:
        second?.kind==="assign"&&second.targets.length===1&&second.values.length===1&&
          named(second.targets[0],name)?second.values[0]:
          second?.kind==="local"&&second.names[0]===name?scalar(second)?.values[0]:undefined;
      if(rhs?.kind!=="binary"||rhs.op!=="or"||(!collapsed&&!named(rhs.left,name))||
         rhs.right.kind!=="literal"||rhs.right.value!==data.fallback||!named(m.object,name))continue;
      const argument=collapsed?rhs.left:init.values[0];
      if(argument?.kind!=="identifier")continue;
      const firstBind=byDecl.get(init)?.[0], stateBind=byDecl.get(pair.state)?.[0], tableBind=byDecl.get(pair.table)?.[0];
      if(!firstBind||!stateBind||!tableBind||
         firstBind.reads.some(r=>r.node!==rhs.left&&r.node!==m.object)||
         firstBind.writes.some(r=>r.statement!==second)||
         !stateBind.captured||[...stateBind.reads,...stateBind.writes].some(r=>r.scope!==cb.body)||
         !tableBind.captured||tableBind.writes.length)continue;
      if(second?.kind==="local"){
        const next=byDecl.get(second)?.[0];
        if(!next||next.reads.length!==1||next.reads[0]!.node!==m.object||next.writes.length)continue;
      }
      // Only the incoming lexical value leaves the packet. The result retains
      // its original local binding, and remains a single result.
      const count=collapsed?4:5;
      ss.splice(at-count+1,count,{...pair.table,values:[{kind:"call",callee:ident(hits[0]!.name),args:[argument],open:false}]});
      at-=count-1;
    }
  }
  const walked=new Set<object>();
  function walk(node:unknown):void{
    if(!node||typeof node!=="object"||walked.has(node))return;
    walked.add(node);
    if((node as {kind?:string}).kind==="block")transform(node as Block);
    for(const child of Object.values(node))walk(child);
  }
  for(const s of ast.body.statements) {
    if(factories.length)walk(s);
    if(s.kind!=="function-decl"||!s.local||s.params.length!==1||s.isVararg||
       s.creationSite?.ownerProtoId!==raw.mainProtoId||s.body.statements.length!==5||
       bindings.filter(b=>b.name===s.name).length!==1)continue;
    const binding=byDecl.get(s)?.find(b=>b.declarationIndex===undefined&&b.scope===ast.body);
    if(!binding||binding.reads.length||binding.writes.length)continue;
    const [prep,a,b,call,ret]=s.body.statements;
    const m=method(call);const pair=m&&packet(m,false);
    if(!m||!pair)continue;
    const main=raw.prototypes[raw.mainProtoId];
    const creation=main?.instructions.find(i=>i.pc===physical(main.id,s.creationSite!.pc));
    const k=main?.constants[creation?.constantIndex??-1];
    if(creation?.opcode!==Opcode.DUPCLOSURE||k?.kind!=="closure"||k.protoId!==pair.owner||
       raw.prototypes[pair.owner]?.numUpvalues!==0||raw.prototypes[pair.owner]?.numParams!==1)continue;
    const param=s.params[0]!;
    const local=scalar(prep);
    const v=prep?.kind==="assign"&&prep.targets.length===1&&prep.values.length===1&&
        named(prep.targets[0],param)&&named(m.object,param) ? prep.values[0] :
      local&&local.definition?.pc===pair.orPc&&local.definition.register===pair.receiver&&
        local.definition.prototypeId===m.evaluation?.ownerProtoId&&named(m.object,local.names[0]!) ? local.values[0] : undefined;
    const locals=localPair(a,b,pair);
    if(v?.kind!=="binary"||v.op!=="or"||!named(v.left,param)||v.right.kind!=="literal"||
       v.right.value!==pair.fallback||!locals||ret?.kind!=="return"||ret.values.length!==1||
       !named(ret.values[0],locals.table.names[0]!))continue;
    factories.push({name:s.name,native:pair});
  }
}
