import {analyzeBindings} from "../analysis/Bindings.js";
import {block,ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

type Call = Extract<Expression,{kind:"call"}>;

function nativeOrder(proto:Prototype, outer:number, first:number, second:number, slots:Uint8Array):boolean {
  const ins=proto.instructions;
  const a=Math.min(first,second), b=Math.max(first,second);
  if (a===b || b-a>12 || outer!==b+6) return false;
  const left=ins[a], lmove=ins[a+1], exit=ins[a+2], right=ins[b], rmove=ins[b+1], late=ins[b+2];
  const compare=ins[b+3], no=ins[b+4], yes=ins[b+5], call=ins[outer];
  // Only the CALL+MOVE branches that feed a single original scalar slot.
  if (left?.opcode!==Opcode.CALL || right?.opcode!==Opcode.CALL ||
      left.call?.resultCount!==1 || right.call?.resultCount!==1 ||
      left.call?.argumentCount!==1 || right.call?.argumentCount!==1 ||
      lmove?.opcode!==Opcode.MOVE || lmove.b!==left.a ||
      rmove?.opcode!==Opcode.MOVE || rmove.b!==right.a || rmove.a!==lmove.a ||
      !exit || (exit.opcode!==Opcode.JUMP&&exit.opcode!==Opcode.JUMPX) || exit.jumpTarget!==late?.pc ||
      late?.opcode!==Opcode.GETUPVAL || late.a===lmove.a || call?.opcode!==Opcode.CALL || call.a!==late.a ||
      call.call?.argumentCount!==1 || call.call?.resultCount!==0 ||
      compare?.opcode!==Opcode.JUMPIFEQ || !compare.uses.includes(lmove.a) ||
      compare.jumpTarget!==yes?.pc || no?.opcode!==Opcode.LOADB || no.a!==call.a+1 || no.b!==0 ||
      no.jumpTarget!==call.pc || yes?.opcode!==Opcode.LOADB || yes.a!==no.a || yes.b!==1 ||
      yes.jumpTarget!==undefined) return false;
  // Both calls are in their own arms of one contiguous native conditional;
  // reject extra effects, alternative entrances, and other late-read layouts.
  const harmless=(op:Opcode)=>op===Opcode.MOVE||op===Opcode.LOADN||op===Opcode.LOADK||op===Opcode.GETUPVAL;
  let gate=a-1;
  while(gate>=0&&a-gate<=5&&harmless(ins[gate]!.opcode)) gate--;
  const guard=ins[gate], alt=ins[a+3];
  if (!guard || !alt || (guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT) || guard.jumpTarget!==alt?.pc ||
      b<=a+3 || ins.slice(a+3,b).some(i=>!harmless(i.opcode))) return false;
  const allowed = new Map([[alt.pc,guard.pc],[late.pc,exit.pc],[yes.pc,compare.pc],[call.pc,no.pc]]);
  const pcs=new Set(ins.slice(gate+1,outer+1).map(i=>i.pc));
  if (proto.instructions.some(i=>i.jumpTarget!==undefined&&pcs.has(i.jumpTarget)&&allowed.get(i.jumpTarget)!==i.pc)) return false;
  const reads=ins.slice(gate+1,a).concat(ins.slice(a+3,b));
  return reads.some(i=>i.opcode===Opcode.GETUPVAL&&slots[i.b]===2);
}

type Edit={body:Block;index:number;statement:Extract<Statement,{kind:"expression-stmt"}>;call:Call;
  test:Extract<Expression,{kind:"binary"}>;value:Extract<Expression,{kind:"if-expr"}>};

/** Preserve a scalar conditional's evaluation before a late captured callee.
 * Re-nesting the conditional would read the callee first and can reorder both
 * observable reads and the compiler's serialized native capture slots. */
export function restoreNativeLateCapturedCallee(ast:Chunk, raw:BytecodeModule, normalized:BytecodeModule):void {
  if (raw.typesVersion<2) return;
  const supported=new Map<number,{proto:Prototype; slots:Uint8Array}>();
  for (const proto of raw.prototypes) {
    if (!proto.numUpvalues) continue;
    const slots=nativeUpvalueTypes(proto,raw.typesVersion);
    if (slots?.includes(2)) supported.set(proto.id,{proto,slots});
  }
  if (!supported.size) return;
  const indices=new Map<number,Map<number,number>>();
  const positions=(p:Prototype)=>{
    let found=indices.get(p.id);
    if (!found) {
      const direct=new Map(p.instructions.map((i,n)=>[i.pc,n]));
      found=new Map((normalized.prototypes[p.id]?.instructions??[]).flatMap(i=>{
        const n=direct.get(i.originalPc??i.pc);
        return n===undefined?[]:[[i.pc,n]];
      }));
      indices.set(p.id,found);
    }
    return found;
  };
  const edits:Edit[]=[], nodes:unknown[]=[ast.body];
  let budget=100000;
  while(nodes.length) {
    if (--budget<0||edits.length>=32) return;
    const node=nodes.pop();
    if (!node||typeof node!=="object") continue;
    const body=node as Block;
    if (body.kind==="block") for (const [index,statement] of body.statements.entries()) {
      if (statement.kind!=="expression-stmt") continue;
      const call=statement.expression;
      if (call.kind!=="call"||call.args.length!==1||!call.evaluation) continue;
      const callee=call.callee;
      if (callee.kind!=="identifier" && !(callee.kind==="binary" && callee.op==="and" &&
          callee.left.kind==="literal" && callee.left.value===true && callee.right.kind==="identifier")) continue;
      const test=call.args[0];
      if (test?.kind!=="binary"||test.op!=="=="||test.right.kind!=="identifier"||test.left.kind!=="if-expr") continue;
      const value=test.left;
      if (value.branches.length||value.test.kind!=="identifier") continue;
      const arms=[value.consequent,value.alternate];
      const sites=arms.map(e=>e.kind==="call"&&e.evaluation?.ownerProtoId===call.evaluation?.ownerProtoId?
        e.evaluation:undefined);
      if (!sites[0]||!sites[1]) continue;
      const owner=supported.get(call.evaluation.ownerProtoId);
      if (!owner) continue;
      const map=positions(owner.proto), outer=map.get(call.evaluation.pc), first=map.get(sites[0].pc), second=map.get(sites[1].pc);
      if (outer===undefined||first===undefined||second===undefined||!nativeOrder(owner.proto,outer,first,second,owner.slots)) continue;
      edits.push({body,index,statement,call,test,value});
    }
    for (const child of Object.values(node)) nodes.push(child);
  }
  if (!edits.length) return;
  const {bindings,globals}=analyzeBindings(ast.body);
  const names=new Set([...globals,...bindings.map(b=>b.name)]);
  for (const {body,index,statement,call,test,value} of edits) {
    let name="branchResult", suffix=1;
    while(names.has(name)) name="branchResult"+(++suffix);
    names.add(name);
    body.statements[index]={kind:"do",body:block([
      {kind:"local",names:[name],values:[value]},
      {...statement,expression:{...call,args:[{...test,left:ident(name)}]}},
    ])};
  }
}
