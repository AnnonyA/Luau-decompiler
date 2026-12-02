import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction as Op} from "../decode/DecodedInstruction.js";

type Call=Extract<Expression,{kind:"call"}>;
type Loc=Extract<Statement,{kind:"local"}>;
type Fn=Extract<Statement,{kind:"function-decl"}>;
const isLiteral=(a:Expression|undefined,b:Expression|undefined)=>
  a?.kind==="literal"&&b?.kind==="literal"&&Object.is(a.value,b.value);
const binary=(e:Expression,op:string)=>e.kind==="binary"&&e.op===op?e:undefined;
const property=(e:Expression)=>e.kind==="property"&&e.object.kind==="identifier"?e:undefined;
const whitelist=new Set([Opcode.GETTABLEKS,Opcode.JUMPIFNOTEQ,Opcode.JUMPXEQKNIL,
  Opcode.FASTCALL1,Opcode.MOVE,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.CALL,Opcode.JUMPXEQKS,
  Opcode.LOADNIL,Opcode.FORGPREP,Opcode.FORGLOOP,Opcode.LOADB,Opcode.JUMP,Opcode.JUMPIFEQ,
  Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.LOADK,Opcode.LOADN,Opcode.LOADKX]);
const literalTree=(e:Expression,depth=0):boolean=>e.kind==="literal"||depth<4&&e.kind==="table"&&
  e.fields.length<=24&&e.fields.every(f=>(!f.key||f.key.kind==="literal"&&f.key.value!==null&&(typeof f.key.value!=="number"||Number.isFinite(f.key.value)))&&literalTree(f.value,depth+1));

/** Re-enclose a certified inline query in its original helper only when the
 * complete native region, register uses, effects and branch targets agree.
 * A single-use property snapshot may cross a fresh closed literal allocation
 * in the emitted AST; it cannot cross a call, assignment or table observation. */
export function recoverNativeEnclosedIteratorRegions(ast:Chunk,module:BytecodeModule):Chunk{
  const main=module.prototypes[module.mainProtoId],raw=main&&normalizationSource(main);
  if(!main||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20_000)return ast;
  const rows=ast.body.statements,analysis=analyzeBindings(ast.body),{bindings}=analysis;
  if(["getfenv","setfenv","debug","require","_G"].some(name=>analysis.globals.has(name)))return ast;
  const references=new Map<Expression,LexicalBinding|null>(),declarations=new Map<object,LexicalBinding[]>();
  const names=new Map<string,number>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const group=declarations.get(b.declaration)??[];group.push(b);declarations.set(b.declaration,group);
    for(const use of [...b.reads,...b.writes])
      references.set(use.node,references.has(use.node)&&references.get(use.node)!==b?null:b);
  }
  function test(e:Expression,resolve:(e:Expression)=>Expression){
    const or=binary(e,"or"),and=or&&binary(or.right,"and"),compare=or&&binary(or.left,"~=");
    if(!and||!compare)return;
    const before=property(resolve(compare.left)),after=property(compare.right),guard=binary(and.left,"~=");
    const nullable=guard&&property(guard.left);
    const q=and.right.kind==="unary"&&and.right.op==="not"?and.right.argument:undefined;
    if(!before||!after||!nullable||guard?.right.kind!=="literal"||guard.right.value!==null||
       q?.kind!=="call"||!q.nativeInlineIteratorQuery||q.args.length!==2||q.open||q.preserveBoundary)return;
    const [a,b]=q.args.map(property);
    if(!a||!b||a.name!==nullable.name||before.name!==after.name)return;
    const x=references.get(before.object),y=references.get(after.object),callee=references.get(q.callee);
    if(!x||!y||x===y||!callee||x!==references.get(nullable.object)||
       x!==references.get(a.object)||y!==references.get(b.object))return;
    return {args:[before.object,after.object],cells:[x,y],q,callee,keys:[before.name,nullable.name,b.name]};
  }
  const originals=new Map(main.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const entryOps=new Map(raw.instructions.map((i,n)=>[i.pc,n]));
  const externally=new Map<number,number[]>();
  for(const op of raw.instructions)if(op.jumpTarget!==undefined){
    const source=externally.get(op.jumpTarget)??[];source.push(op.pc);externally.set(op.jumpTarget,source);
  }
  function child(s:Fn){
    const n=s.creationSite?.ownerProtoId===main!.id?entryOps.get(originals.get(s.creationSite.pc)??-1):undefined;
    if(n===undefined)return;
    const op=raw!.instructions[n]!,k=raw!.constants[op.d];
    const id=op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:
      op.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[op.d]:undefined;
    return id===undefined?undefined:module.prototypes[id];
  }
  const helpers=rows.flatMap((s,n)=>{
    if(s.kind!=="function-decl"||!s.local||s.isVararg||s.params.length!==2||s.body.statements.length!==2||
       names.get(s.name)!==1)return [];
    const [head,tail]=s.body.statements;
    if(head?.kind!=="if"||head.branches.length||head.alternate||head.consequent.statements.length!==1||
       tail?.kind!=="return"||tail.values.length!==1)return [];
    const one=head.consequent.statements[0];
    if(one?.kind!=="return"||one.values.length!==1||one.values[0]?.kind!=="literal"||
       tail.values[0]?.kind!=="literal"||isLiteral(one.values[0],tail.values[0]))return [];
    const shape=test(head.test,e=>e),p=child(s),q=shape?.q.nativeInlineIteratorQuery;
    const root=declarations.get(s)?.find(b=>b.scope===ast.body);
    if(!shape||!q||!p||q.ownerProtoId!==p.id||!root||root.writes.length||
       shape.cells.some((b,i)=>b.declaration!==s||b.scope!==s.body||b.declarationIndex!==i||b.writes.length||b.captured))return [];
    const body=normalizationSource(p);
    if(!body.lineInfo||body.numUpvalues||body.feedback.length||body.instructions.length>72||
       body.instructions.filter(op=>op.opcode===Opcode.RETURN).length!==2)return [];
    return [{n,fn:s,shape,body,yes:one.values[0],no:tail.values[0]}];
  });
  if(!helpers.length)return ast;
  const equalArray=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((x,n)=>x===b[n]);
  function sign(p:Prototype,op:Op):string|undefined{
    if(op.constantIndex!==undefined){
      const c=p.constants[op.constantIndex];
      if(c?.kind!=="string"&&c?.kind!=="import"&&c?.kind!=="number")return;
      const value=c.kind==="import"?c.path:c.kind==="number"?Object.is(c.value,-0)?"-0":String(c.value):c.value;
      return JSON.stringify([c.kind,value,op.opcode===Opcode.JUMPXEQKS?op.aux!>>>31:0]);
    }
    if(op.opcode===Opcode.CALL||op.opcode===Opcode.LOADB)return op.b+":"+op.c;
    if(op.opcode===Opcode.FASTCALL1)return String(op.a);
    if(op.opcode===Opcode.FORGLOOP||op.opcode===Opcode.JUMPXEQKNIL)return String(op.aux);
    if(op.opcode===Opcode.LOADN)return String(op.d);
    return "";
  }
  function packet(h:typeof helpers[number],q:NonNullable<Call["nativeInlineIteratorQuery"]>):boolean{
    const a=h.body.instructions,b=raw!.instructions,sub=h.shape.q.nativeInlineIteratorQuery!;
    const offset=a.findIndex(i=>i.pc===sub.firstPc),aExit=a.findIndex(i=>i.pc===sub.endPc);
    const startQuery=entryOps.get(q.firstPc),endQuery=entryOps.get(q.endPc);
    if(offset<4||startQuery===undefined||endQuery===undefined||aExit<offset||
       aExit-offset!==endQuery-startQuery||q.ownerProtoId!==main!.id||q.helperProtoId!==sub.helperProtoId)return false;
    const start=startQuery-offset,end=start+a.length-1;
    if(start<0||end>=b.length||a[0]?.opcode!==Opcode.GETTABLEKS||a[1]?.opcode!==Opcode.GETTABLEKS||
       a[0].b!==0||a[1].b!==1||a.at(-1)?.opcode!==Opcode.RETURN)return false;
    const dx=b[start]!.a-a[0].a,parameters=[b[start]!.b,b[start+1]!.b];
    const rebase=(r:number)=>r<2?parameters[r]!:r+dx;
    const position=new Map(a.map((op,n)=>[op.pc,n]));
    const startPC=b[start]!.pc,endPC=b[end]!.pc;
    if(parameters[0]===parameters[1]||parameters.some(r=>r>=dx+2&&r<=dx+h.body.maxStackSize-1))return false;
    for(let i=0;i<a.length;i++){
      const x=a[i]!,y=b[start+i]!;
      if(i>0&&i<a.length-1&&externally.get(y.pc)?.some(pc=>pc<startPC||pc>=endPC))return false;
      if(x.opcode===Opcode.RETURN){
        if(x.b!==2||!i||a[i-1]!.defs[0]!==x.a||
           i!==a.length-1&&(y.opcode!==Opcode.JUMP||y.jumpTarget!==endPC||lineAt(h.body,x.pc)!==lineAt(raw!,y.pc)))return false;
        continue;
      }
      if(x.opcode!==y.opcode||!whitelist.has(x.opcode)||lineAt(h.body,x.pc)!==lineAt(raw!,y.pc)||
         sign(h.body,x)===undefined||sign(h.body,x)!==sign(raw!,y)||!equalArray(x.uses.map(rebase),y.uses))return false;
      const output=a[i+1]?.opcode===Opcode.RETURN;
      if(output){
        if(![Opcode.LOADK,Opcode.LOADN,Opcode.LOADKX,Opcode.LOADB].includes(x.opcode)||
           x.defs.length!==1||y.defs.length!==1||y.defs[0]!==b[end-1]!.a)return false;
      }else if(!equalArray(x.defs.map(rebase),y.defs))return false;
      if(x.jumpTarget!==undefined){
        const t=position.get(x.jumpTarget);
        if(t===undefined||t>=a.length-1||y.jumpTarget!==b[start+t]!.pc)return false;
      }else if(y.jumpTarget!==undefined)return false;
    }
    return true;
  }
  const order=new Map(rows.map((s,i)=>[s,i])),remove=new Set<Statement>(),replace=new Map<Statement,Statement>();
  for(const [n,row] of rows.entries()){
    if((row.kind!=="assign"&&row.kind!=="local")||row.values.length!==1||
       row.kind==="assign"&&(row.targets.length!==1||row.targets[0]?.kind!=="identifier")||
       row.kind==="local"&&row.names.length!==1)continue;
    const v=row.values[0];
    if(v?.kind!=="if-expr"||v.branches.length)continue;
    let snapshot:Loc|undefined;
    const shape=test(v.test,e=>{
      if(e.kind!=="identifier")return e;
      const cell=references.get(e),s=cell?.declaration as Loc|undefined;
      if(!cell||cell.captured||cell.writes.length||cell.reads.length!==1||cell.reads[0]!.statement!==row||
         s?.kind!=="local"||s.names.length!==1||s.values.length!==1||remove.has(s))return e;
      const lookup=property(s.values[0]!);
      if(!lookup||lookup.object.kind!=="identifier")return e;
      const objectName=lookup.object.name;
      const at=order.get(s);
      if(at===undefined||at>=n||n-at>3||rows.slice(at+1,n).some(t=>t.kind!=="local"||t.names.length!==1||
        t.values.length>1||t.values.length===1&&(t.values[0]?.kind!=="table"||!literalTree(t.values[0]))||
        t.names[0]===objectName))return e;
      snapshot=s;return lookup;
    });
    if(!shape||shape.cells.some(b=>b.captured||b.scope!==ast.body||names.get(b.name)!==1))continue;
    const choices=helpers.filter(h=>h.n<n&&h.shape.callee===shape.callee&&
      h.shape.keys.every((k,i)=>k===shape.keys[i])&&isLiteral(h.yes,v.consequent)&&isLiteral(h.no,v.alternate)&&
      packet(h,shape.q.nativeInlineIteratorQuery!));
    if(choices.length!==1)continue;
    if(snapshot)remove.add(snapshot);
    const call:Call={kind:"call",callee:ident(choices[0]!.fn.name),args:shape.args,open:false};
    // An immediately initialized previously empty cell is scope-equivalent;
    // the helper and its arguments cannot refer to that result binding.
    const previous=rows[n-1];
    if(row.kind==="assign"&&previous?.kind==="local"&&previous.names.length===1&&!previous.values.length){
      const dest=references.get(row.targets[0]!);
      if(dest?.declaration===previous&&!dest.captured&&dest.writes.length===1&&!shape.cells.includes(dest)){
        remove.add(row);replace.set(previous,{...previous,values:[call]});continue;
      }
    }
    replace.set(row,{...row,values:[call]});
  }
  return replace.size?{...ast,body:{...ast.body,statements:rows.filter(r=>!remove.has(r)).map(r=>replace.get(r)??r)}}:ast;
}
