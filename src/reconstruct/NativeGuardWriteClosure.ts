import {analyzeBindings, type LexicalBinding} from "../analysis/Bindings.js";
import {block, lit, type Chunk, type Expression, type FunctionExpression, type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";

function numeric(p:Prototype,i:DecodedInstruction|undefined):number|undefined {
  if (i?.opcode===Opcode.LOADN) return i.d;
  const k=p.constants[i?.constantIndex??-1];
  return k?.kind==="number"&&Number.isFinite(k.value)?k.value:undefined;
}

/** Recover an optimizer-inlined pure arithmetic guard that writes one proved
 * private number cell. The unused child and the complete inlined packet
 * must agree; lexical ownership and the escape proof are independent. */
export function restoreNativeGuardWriteClosure(ast:Chunk, raw:BytecodeModule, normal:BytecodeModule):void {
  const main=raw.prototypes[raw.mainProtoId],layout=normal.prototypes[raw.mainProtoId];
  if (!main||!layout||raw.typesVersion<2||!main.lineInfo||main.instructions.length>4096) return;
  const eligible=new Map<number,Prototype[]>();
  // O2 can leave an emitted prototype in the module while removing its
  // parent's child-table entry. Prove the orphan is in the root's source
  // region, not nested in another possible owner.
  const children=raw.prototypes.filter(p=>p.id<main.id && !raw.prototypes.some(q=>q!==main && q!==p &&
    q.lineDefined<=p.lineDefined && q.instructions.some(i=>(lineAt(q,i.pc)??0)>=p.lineDefined)));
  for (const p of children) {
    if (p.numUpvalues!==1 || p.numParams!==0 || p.isVararg || p.instructions.length!==5 ||
        p.lineDefined<=0 || !p.lineInfo || raw.prototypes.some(q=>q.instructions.some(i=>
          i.opcode===Opcode.NEWCLOSURE&&q.childProtoIds[i.d]===p.id ||
          i.opcode===Opcode.DUPCLOSURE&&q.constants[i.constantIndex??-1]?.kind==="closure"&&
            (q.constants[i.constantIndex??-1] as {protoId?:number}).protoId===p.id))) continue;
    const [get,add,set,yes,ret]=p.instructions;
    const n=numeric(p,add);
    if (get?.opcode!==Opcode.GETUPVAL||get.a!==0||get.b!==0||add?.opcode!==Opcode.ADDK||add.a!==0||add.b!==0||
        n===undefined||set?.opcode!==Opcode.SETUPVAL||set.a!==0||set.b!==0||
        yes?.opcode!==Opcode.LOADB||yes.a!==0||yes.b!==1||yes.c!==0||
        ret?.opcode!==Opcode.RETURN||ret.a!==0||ret.b!==2) continue;
    const list=eligible.get(n); if(list)list.push(p);else eligible.set(n,[p]);
  }
  if (!eligible.size) return;
  const {bindings,globals}=analyzeBindings(ast.body);
  if (["debug","getfenv","setfenv"].some(g=>globals.has(g))) return;
  const use=new Map<object,LexicalBinding>();
  for (const b of bindings) for (const x of [...b.reads,...b.writes]) use.set(x.node,b);
  const parents=new Map<object,{parent:object|undefined; root:number}>();
  const indexTree=(node:unknown,parent:object|undefined,root:number):void=>{
    if (!node||typeof node!=="object")return;
    if(Array.isArray(node)){node.forEach(x=>indexTree(x,parent,root));return;}
    parents.set(node,{parent,root});
    Object.values(node).forEach(x=>indexTree(x,node,root));
  };
  for(const [i,s] of ast.body.statements.entries())indexTree(s,undefined,i);
  const ownedBy=(node:object,target:object)=>{
    for(let p:object|undefined=node;p;p=parents.get(p)?.parent)if(p===target)return true;
    return false;
  };
  const rawAt=new Map(main.instructions.map((i,index)=>[i.pc,index]));
  const ordinaryTable=(b:LexicalBinding,through:number):boolean=>{
    if(b.scope!==ast.body||b.writes.length||b.declaration.kind!=="local"||
       b.declaration.values.length!==1||b.declaration.names.length!==1||
       b.declaration.values[0]?.kind!=="table"||b.declaration.values[0].fields.length!==0) return false;
    return b.reads.every(ref=>{
      const f=parents.get(ref.node);
      if(!f || f.root>through)return f!==undefined;
      const p=f.parent as Expression|undefined;
      if(p?.kind==="unary"&&p.op==="#"&&p.argument===ref.node)return true;
      const owner=p&&parents.get(p)?.parent as Statement|undefined;
      return p?.kind==="index"&&p.table===ref.node&&owner?.kind==="assign"&&owner.targets.includes(p);
    });
  };
  for(const [loopIndex,loop] of ast.body.statements.entries()){
    if(loop.kind!=="while"||loop.test.kind!=="literal"||loop.test.value!==true||loop.body.statements.length!==6)continue;
    const [seed,tag,decl,store,bump,guard]=loop.body.statements;
    if(seed?.kind!=="local"||seed.names.length!==1||seed.values.length!==1||!seed.definition||
       seed.definition.prototypeId!==main.id||tag?.kind!=="local"||tag.values.length!==1||
       decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1||
       decl.values[0]?.kind!=="function-expr"||store?.kind!=="assign"||store.targets.length!==1||store.values.length!==1||
       bump?.kind!=="compound-assign"||bump.op!=="+"||bump.target.kind!=="identifier"||bump.value.kind!=="literal"||
       typeof bump.value.value!=="number"||!Number.isFinite(bump.value.value)||guard?.kind!=="if"||
       guard.alternate||guard.branches.length||guard.consequent.statements.length!==2)continue;
    const [change,leave]=guard.consequent.statements;
    if(change?.kind!=="compound-assign"||change.op!=="+"||change.target.kind!=="identifier"||
       change.value.kind!=="literal"||typeof change.value.value!=="number"||leave?.kind!=="break") continue;
    const cell=use.get(change.target), step=use.get(bump.target);
    if(cell?.declaration!==seed||!cell.captured||step?.captured||step?.scope!==ast.body||
       step.declaration.kind!=="local"||step.declaration.names.length!==1||step.declaration.values.length!==1||
       step.declaration.values[0]?.kind!=="literal"||typeof step.declaration.values[0].value!=="number"||
       !step.writes.every(r=>r.statement===bump))continue;
    const initial=seed.values[0];
    if(initial?.kind!=="binary"||initial.op!=="*"||initial.left.kind!=="identifier"||use.get(initial.left)!==step||
       initial.right.kind!=="literal"||typeof initial.right.value!=="number"||!Number.isFinite(initial.right.value))continue;
    const worker=decl.values[0];
    if(!cell.writes.every(r=>r.statement===change||ownedBy(r.node,worker)))continue;
    const target=store.targets[0], payload=store.values[0];
    if(target?.kind!=="index"||target.table.kind!=="identifier"||payload?.kind!=="table")continue;
    const table=use.get(target.table), fn=bindings.find(b=>b.declaration===decl);
    if(!table||!ordinaryTable(table,loopIndex)||!fn||fn.captured||fn.writes.length||fn.reads.length!==1||
       !payload.fields.some(f=>f.value===fn.reads[0]!.node))continue;
    let test=guard.test;
    if(test.kind==="unary"&&test.op==="not"&&test.argument.kind==="unary"&&test.argument.op==="not")test=test.argument.argument;
    if(test.kind!=="binary"||test.op!==">="||test.left.kind!=="identifier"||use.get(test.left)!==cell||
       test.right.kind!=="literal"||typeof test.right.value!=="number")continue;
    const start=rawAt.get(seed.definition.pc);
    const first=start===undefined?undefined:main.instructions[start];
    if(first?.opcode!==Opcode.MULK||first.a!==seed.definition.register||numeric(main,first)!==initial.right.value)continue;
    const reg=first.a;
    const increment=change.value.value;
    const hot=eligible.get(increment);
    if(hot?.length!==1)continue;
    const orphan=hot[0]!;
    const loopPacket=main.instructions.slice(start!+1,start!+37);
    const setter=loopPacket.findIndex(i=>i.opcode===Opcode.ADDK&&i.a===reg&&i.b===reg&&numeric(main,i)===increment&&
      lineAt(main,i.pc)===lineAt(orphan,orphan.instructions[1]!.pc));
    if(setter<2)continue;
    const [threshold,check,write,trueValue,route,closeFalse,back,closeTrue]=loopPacket.slice(setter-2,setter+6);
    if(!threshold||!check||!write||!trueValue||!route||!closeFalse||!back||!closeTrue||
       threshold.a!==check.a||threshold.a===reg||
       ![Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX].includes(threshold.opcode)||numeric(main,threshold)!==test.right.value||
       check.opcode!==Opcode.JUMPIFNOTLE||check.aux!==reg||check.jumpTarget!==closeFalse.pc||
       trueValue.opcode!==Opcode.LOADB||trueValue.a===reg||trueValue.b!==1||trueValue.c!==0||route.opcode!==Opcode.JUMPIF||
       main.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>threshold.pc&&i.jumpTarget<=route.pc)||
       route.a!==trueValue.a||route.jumpTarget!==closeTrue.pc||closeFalse.opcode!==Opcode.CLOSEUPVALS||
       closeFalse.a!==reg||closeTrue.opcode!==Opcode.CLOSEUPVALS||closeTrue.a!==reg||
       back.opcode!==Opcode.JUMPBACK||back.jumpTarget!==first.pc||lineAt(main,check.pc)!==orphan.lineDefined||
       lineAt(main,trueValue.pc)!==lineAt(orphan,orphan.instructions[3]!.pc))continue;
    const found:DecodedInstruction|undefined=worker.creationSite&&layout.instructions.find(i=>i.pc===worker.creationSite!.pc);
    const rawWorker=found&&rawAt.get(found.originalPc??found.pc);
    if(rawWorker===undefined||worker.creationSite?.ownerProtoId!==main.id||
       main.instructions[rawWorker]?.opcode!==Opcode.NEWCLOSURE||
       main.instructions[rawWorker+1]?.capture?.type!==CaptureType.REF||
       main.instructions[rawWorker+1]?.capture?.source!==reg)continue;
    const thunk:FunctionExpression={kind:"function-expr",params:[],isVararg:false,
       body:block([change,{kind:"return",values:[lit(true)]}]),line:orphan.lineDefined};
    const call:Expression={kind:"call",callee:{kind:"paren",expression:thunk},args:[],open:false};
    guard.test={kind:"binary",op:"and",left:test,right:call};
    guard.consequent.statements=[leave];
  }
}
