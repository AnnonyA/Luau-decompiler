import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {BuiltinFunction,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction as Op} from "../decode/DecodedInstruction.js";

type F=Extract<Statement,{kind:"function-decl"}>;
type Loop=Extract<Statement,{kind:"generic-for"}>;
type Call=Extract<Expression,{kind:"call"}>;
const unwrap=(e:Expression):Expression=>e.kind==="paren"?unwrap(e.expression):e;
const ifNeeds=(s:Statement|undefined)=>s?.kind==="if"&&!s.branches.length?s:undefined;
const prop=(e:Expression|undefined)=>e?.kind==="property"&&e.object.kind==="identifier"?e:undefined;
const one=(s:Statement|undefined)=>s?.kind==="return"&&s.values.length===1?s.values[0]:undefined;
const primary=new Set([Opcode.GETTABLEKS,Opcode.JUMPXEQKNIL,Opcode.MOVE,Opcode.LOADNIL,Opcode.FORGPREP,
  Opcode.JUMPIFNOTEQ,Opcode.FORGLOOP,Opcode.JUMPXEQKS,Opcode.LOADK,Opcode.LOADKX,Opcode.NAMECALL,Opcode.CALL,Opcode.JUMP]);
const same=(p:readonly number[],q:readonly number[])=>p.length===q.length&&p.every((x,i)=>x===q[i]);

/** A conditional iterator search with a scalar native fallback can be
 * inlined as a loop latch plus a duplicated AST tail. Restore the retained
 * helper only when the loop, output register, exact fallback, fields and
 * every native arc are still identical. */
export function recoverNativeIteratorScalarTails(ast:Chunk,mod:BytecodeModule):Chunk{
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G","debug","require"].some(g=>globals.has(g)))return ast;
  const refs=new Map<object,LexicalBinding|null>(),decls=new Map<object,LexicalBinding[]>(),names=new Map<string,number>();
  for(const b of bindings){
    const d=decls.get(b.declaration)??[];d.push(b);decls.set(b.declaration,d);
    names.set(b.name,(names.get(b.name)??0)+1);
    for(const use of [...b.reads,...b.writes])refs.set(use.node,refs.has(use.node)&&refs.get(use.node)!==b?null:b);
  }
  function make(p:Prototype){
    const raw=normalizationSource(p);
    if(!raw.lineInfo||raw.feedback.length||raw.instructions.length>15000)return;
    const loc=new Map(raw.instructions.map((x,i)=>[x.pc,i])),orig=new Map(p.instructions.map(x=>[x.pc,x.originalPc??x.pc]));
    const entries=new Map<number,number[]>();
    for(const x of raw.instructions)if(x.jumpTarget!==undefined){
      const group=entries.get(x.jumpTarget)??[];group.push(x.pc);entries.set(x.jumpTarget,group);
    }
    return {raw,loc,orig,entries};
  }
  const memo=new Map<number,ReturnType<typeof make>>();
  const load=(id:number)=>{
    if(!memo.has(id)){const p=mod.prototypes[id];memo.set(id,p?make(p):undefined);}
    return memo.get(id);
  };
  const root=load(mod.mainProtoId);
  if(!root)return ast;
  function child(s:F){
    if(s.creationSite?.ownerProtoId!==mod.mainProtoId)return;
    const index=root!.loc.get(root!.orig.get(s.creationSite.pc)??-1);
    if(index===undefined)return;
    const op=root!.raw.instructions[index]!,c=root!.raw.constants[op.d];
    const id=op.opcode===Opcode.DUPCLOSURE&&c?.kind==="closure"?c.protoId:
      op.opcode===Opcode.NEWCLOSURE?root!.raw.childProtoIds[op.d]:undefined;
    return id===undefined?undefined:load(id);
  }
  function fallback(e:Expression|undefined,obj:LexicalBinding){
    if(!e)return;
    const call=unwrap(e),p=call.kind==="call"&&call.args.length===1?prop(call.args[0]):undefined;
    if(call.kind!=="call"||!call.nativeRestoredScalarGuard||call.open||call.callee.kind!=="identifier"||
       !p||refs.get(p.object)!==obj)return;
    const callee=refs.get(call.callee);
    if(callee&&!callee.writes.length)return {call,p,callee,seal:call.nativeRestoredScalarGuard};
  }
  function enclosing(e:Expression){
    if(e.kind!=="binary"||e.op!=="~="||e.right.kind!=="literal"||e.right.value!==null)return;
    const p=prop(e.left),obj=p&&refs.get(p.object);
    if(p&&obj)return {p,obj};
  }
  function loop(l:Statement|undefined,obj:LexicalBinding){
    if(l?.kind!=="generic-for"||l.iterators.length!==1||l.iterators[0]?.kind!=="identifier"||
       l.names.length!==2||l.body.statements.length!==1)return;
    const b=refs.get(l.iterators[0]),c=ifNeeds(l.body.statements[0]);
    if(!b||b===obj||!c||c.alternate||c.test.kind!=="binary"||c.test.op!=="=="||
       c.test.right.kind!=="identifier"||refs.get(c.test.right)!==obj)return;
    const p=prop(c.test.left),item=p&&refs.get(p.object);
    if(!p||!item||item.declaration!==l||item.scope!==l.body||item.declarationIndex!==1||item.writes.length||item.captured)return;
    return {iterator:l,read:l.iterators[0],cell:b,guard:c,member:p,item};
  }
  function field(e:Expression|undefined,item:LexicalBinding){
    const p=prop(e);
    return p&&refs.get(p.object)===item?p:undefined;
  }
  const helpers=ast.body.statements.flatMap((s,index)=>{
    if(s.kind!=="function-decl"||!s.local||s.params.length!==2||s.isVararg||names.get(s.name)!==1||
       s.body.statements.length!==2)return [];
    const [start,last]=s.body.statements,cond=ifNeeds(start);
    if(!cond||cond.alternate||cond.consequent.statements.length!==1)return [];
    const a=enclosing(cond.test),l=a&&loop(cond.consequent.statements[0],a.obj),p=child(s);
    if(!a||!l||!p||p.raw.numParams!==2||p.raw.numUpvalues||p.raw.instructions.length>48||
       l.guard.consequent.statements.length!==1)return [];
    const by=decls.get(s)??[];
    if(!by.some(b=>b.scope===ast.body&&!b.writes.length)||
       [a.obj,l.cell].some((b,i)=>b.declaration!==s||b.scope!==s.body||b.declarationIndex!==i||b.writes.length||b.captured))return [];
    const f=fallback(one(last),a.obj),value=field(one(l.guard.consequent.statements[0]),l.item);
    if(!f||!value||f.seal.ownerProtoId!==p.raw.id)return [];
    return [{s,index,p,a,l,f,value}];
  });
  if(!helpers.length)return ast;
  function sign(p:Prototype,op:Op):string|undefined{
    if(op.constantIndex!==undefined){
      const v=p.constants[op.constantIndex];
      return v?.kind==="string"?JSON.stringify([v.value,op.opcode===Opcode.JUMPXEQKS?op.aux!>>>31:0]):undefined;
    }
    if(op.opcode===Opcode.JUMPXEQKNIL||op.opcode===Opcode.FORGLOOP)return String(op.aux);
    if(op.opcode===Opcode.CALL)return op.b+":"+op.c;
    return "";
  }
  function certify(h:typeof helpers[number],f:NonNullable<ReturnType<typeof fallback>>){
    const p=load(f.seal.ownerProtoId);
    if(!p||p.raw.id===h.p.raw.id||f.seal.helperProtoId!==h.f.seal.helperProtoId)return false;
    const x=h.p.raw.instructions,y=p.raw.instructions,inner=h.p.loc.get(h.f.seal.firstPc),inlined=p.loc.get(f.seal.firstPc);
    if(inner===undefined||inlined===undefined||inner<8||inlined<inner)return false;
    const start=inlined-inner,end=start+x.length-1;
    const numberOfExits=x.filter(i=>i.opcode===Opcode.RETURN).length;
    if(end>=y.length||x.at(-1)?.opcode!==Opcode.RETURN||numberOfExits<2||numberOfExits>4||
       x[0]!.opcode!==Opcode.GETTABLEKS||x[0]!.b!==0||x[2]!.opcode!==Opcode.MOVE||x[2]!.b!==1)return false;
    const first=y[start]!,exit=y[end]!,root0=first.b,root1=y[start+2]!.b;
    const offset=first.a-x[0]!.a;
    if(root0===root1||[root0,root1].some(r=>r>=offset+2&&r<offset+h.p.raw.maxStackSize))return false;
    // The native compiler releases the iterator packet before allocating
    // the fallback receiver; that second lexical interval can use a
    // different flat register rebase. Anchor both physical producers.
    const tail=inner-1,left=x[tail],right=y[start+tail];
    if(left?.opcode!==Opcode.GETTABLEKS||right?.opcode!==Opcode.GETTABLEKS||left.b!==0||right.b!==root0||
       x[tail-1]?.opcode!==Opcode.FORGLOOP)return false;
    const alternative=right.a-left.a;
    if([root0,root1].some(r=>r>=alternative+2&&r<alternative+h.p.raw.maxStackSize))return false;
    for(let i=0;i<x.length-1;i++){
      const a=x[i]!,b=y[start+i]!,slot=(r:number)=>r===0?root0:r===1?root1:r+(i>=tail?alternative:offset);
      if(!lineAt(h.p.raw,a.pc)||lineAt(h.p.raw,a.pc)!==lineAt(p.raw,b.pc)||
         i&&p.entries.get(b.pc)?.some(pc=>pc<first.pc||pc>=exit.pc))return false;
      if(a.opcode===Opcode.RETURN){
        if(a.b!==2||b.opcode!==Opcode.JUMP||b.jumpTarget!==exit.pc)return false;
        continue;
      }
      if(a.opcode!==b.opcode||!primary.has(a.opcode)||sign(h.p.raw,a)===undefined||
         sign(h.p.raw,a)!==sign(p.raw,b)||!same(a.uses.map(slot),b.uses))return false;
      if(x[i+1]?.opcode===Opcode.RETURN){
        if(a.defs.length!==1||a.defs[0]!==x[i+1]!.a||b.defs.length!==1||b.defs[0]!==y[end-1]!.a)return false;
      }else if(!same(a.defs.map(slot),b.defs))return false;
      if(a.jumpTarget!==undefined){
        const t=h.p.loc.get(a.jumpTarget);
        if(t===undefined||t>=x.length-1||b.jumpTarget!==y[start+t]!.pc)return false;
      }else if(b.jumpTarget!==undefined)return false;
    }
    return f.seal.endPc===exit.pc&&h.f.seal.endPc===x.at(-1)!.pc&&{m:p,end,result:y[end-1]!.a};
  }
  const outer=new Map<object,number|null>();
  let fuel=95000;
  for(const [n,row] of ast.body.statements.entries()){
    const pending:unknown[]=[row],seen=new Set<object>();
    while(pending.length){
      const node=pending.pop();
      if(!node||typeof node!=="object"||seen.has(node))continue;
      if(--fuel<0)return ast;
      seen.add(node);outer.set(node,outer.has(node)&&outer.get(node)!==n?null:n);pending.push(...Object.values(node));
    }
  }
  const assign=(s:Statement|undefined)=>s?.kind==="assign"&&s.values.length===1&&
     s.targets.length===1&&s.targets[0]?.kind==="identifier"?s:undefined;
  let changed=0;
  const removable=new Set<Statement>(),replacements=new Map<Statement,Statement>();
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements.map((row,i)=>{
      const s=ifNeeds(row),a=s&&enclosing(s.test),index=outer.get(row);
      if(changed>=24||!a||!s||index===null||index===undefined||a.obj.captured||
         s.consequent.statements.length!==3||s.alternate?.statements.length!==1)return row;
      const [control,search,normal]=s.consequent.statements,l=loop(search,a.obj),tail=ifNeeds(normal);
      if(control?.kind!=="local"||control.names.length!==1||control.values.length!==1||
         control.values[0]?.kind!=="literal"||control.values[0].value!==true||!l||l.cell.captured||
         !tail||tail.alternate||tail.test.kind!=="identifier"||tail.consequent.statements.length!==1||
         l.guard.consequent.statements.length!==3)return row;
      const flag=decls.get(control)?.[0],end=assign(tail.consequent.statements[0]),alt=assign(s.alternate.statements[0]);
      const [success,reset,brk]=l.guard.consequent.statements,gain=assign(success),falsify=assign(reset);
      const output=gain&&refs.get(gain.targets[0]!),primaryField=gain&&field(gain.values[0],l.item);
      if(!flag||flag.reads.length!==1||flag.writes.length!==1||flag.captured||refs.get(tail.test)!==flag||
         !falsify||refs.get(falsify.targets[0]!)!==flag||falsify.values[0]?.kind!=="literal"||falsify.values[0].value!==false||
         brk?.kind!=="break"||!output||output.captured||!primaryField||!end||!alt||
         refs.get(end.targets[0]!)!==output||refs.get(alt.targets[0]!)!==output)return row;
      const f=fallback(end.values[0],a.obj),g=fallback(alt.values[0],a.obj);
      if(!f||!g||f.callee!==g.callee||f.p.name!==g.p.name||f.seal.ownerProtoId!==g.seal.ownerProtoId||
         f.seal.firstPc!==g.seal.firstPc||f.seal.endPc!==g.seal.endPc)return row;
      const candidates=helpers.flatMap(h=>{
        if(h.index>=index||h.a.p.name!==a.p.name||h.l.member.name!==l.member.name||
          h.f.callee!==f.callee||h.f.p.name!==f.p.name||h.value.name!==primaryField.name)return [];
        const seal=certify(h,f);return seal?[{h,seal}]:[];
      });
      if(candidates.length!==1)return row;
      const {h,seal}=candidates[0]!;
      const recovered:Call={kind:"call",callee:ident(h.s.name),args:[a.p.object,l.read],open:false,nativeRestoredDecision:true};
      changed++;
      // The original table.insert fastcall consumed the scalar directly.
      // Confirm the fallback's import is after the native segment, exactly
      // where recompiling this builtin will evaluate it. A closure capture,
      // written import, or intervening observation needs the separate cell.
      const sink=b.statements[i+1],value=sink?.kind==="expression-stmt"?sink.expression:undefined;
      const decl=output.declaration;
      if(sink?.kind==="expression-stmt"&&value?.kind==="call"&&value.callee.kind==="property"&&
         value.callee.name==="insert"&&value.callee.object.kind==="identifier"&&value.callee.object.name==="table"&&
         !refs.has(value.callee.object)&&!globalWrites.has("table")&&!value.preserveBoundary&&!value.open&&
         value.args.length===3&&value.args[0]?.kind==="identifier"&&refs.get(value.args[0])?.captured===false&&
         value.args[1]?.kind==="literal"&&typeof value.args[1].value==="number"&&refs.get(value.args[2]!)===output&&
         output.reads.length===1&&output.reads[0]!.statement===sink&&output.writes.length===3&&
         decl.kind==="local"&&decl.names.length===1&&!decl.values.length&&!decl.types?.some(Boolean)&&
         value.evaluation?.ownerProtoId===seal.m.raw.id){
        const ops=seal.m.raw.instructions,fast=ops[seal.end]!,at=seal.m.loc.get(seal.m.orig.get(value.evaluation.pc)??-1);
        const get=at===undefined?undefined:ops[at-1],call=at===undefined?undefined:ops[at],k=get&&seal.m.raw.constants[get.constantIndex??-1];
        if(at!==undefined&&at>seal.end&&at<=seal.end+5&&fast.opcode===Opcode.FASTCALL3&&
           fast.builtinId===BuiltinFunction.TABLE_INSERT&&fast.uses.at(-1)===seal.result&&
           fast.jumpTarget===ops[at+1]?.pc&&get?.opcode===Opcode.GETIMPORT&&k?.kind==="import"&&
           k.path.join(".")==="table.insert"&&call?.opcode===Opcode.CALL&&call.b===4&&call.c===1&&
           get.a===call.a&&ops.slice(seal.end+1,at-1).every(op=>op.opcode===Opcode.MOVE)){
          removable.add(decl);removable.add(row);
          replacements.set(sink,{...sink,expression:{...value,args:[value.args[0],value.args[1],{kind:"paren",expression:recovered}]}});
          return row;
        }
      }
      return {...gain!,values:[recovered]};
    });
    return rows.some((r,i)=>r!==b.statements[i])?{...b,statements:rows}:b;
  });
  if(!changed)return ast;
  const final=removable.size?rewriteBlocks(body,b=>{
    const rows=b.statements.filter(r=>!removable.has(r)).map(r=>replacements.get(r)??r);
    return rows.length===b.statements.length&&rows.every((r,i)=>r===b.statements[i])?b:{...b,statements:rows};
  }):body;
  return {...ast,body:final};
}
