import {analyzeBindings, type LexicalBinding} from "../analysis/Bindings.js";
import {block, ident, type Block, type Chunk, type Expression, type Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** Keep a native scalar concatenation's call handoff distinct when an old
 * compiler staged it separately in a string-growth loop. This avoids inducing
 * extra overlap between large argument temporaries on modern recompilation.
 * Never change the concat tree, the callee capture, or argument arity. */
export function recoverLegacyConcatHandoffs(ast: Chunk, module: BytecodeModule): Chunk {
  if (module.version !== 4 && module.version !== 5) return ast;
  const lexical = analyzeBindings(ast.body);
  const owners = new Map<Expression,LexicalBinding>();
  const names = new Set([...lexical.globals,...lexical.bindings.map(b=>b.name)]);
  for (const b of lexical.bindings) for (const ref of [...b.reads,...b.writes]) owners.set(ref.node,b);
  const reserve = (hint:string) => {
    let name=hint;
    for (let i=2; names.has(name); i++) name=hint+i;
    names.add(name);
    return name;
  };
  const isConcat = (e:Expression|undefined): e is Extract<Expression,{kind:"binary"}> =>
    e?.kind === "binary" && e.op === "..";
  const staged = new Map<Statement,Statement>();
  const native = (call: Extract<Expression,{kind:"call"}>):boolean => {
    const site = call.evaluation;
    if (!site || site.operandPcs.length !== 3) return false;
    const p = module.prototypes[site.ownerProtoId];
    if (!p || p.maxStackSize>96) return false;
    const insn = p.instructions.find(i=>i.pc===site.pc);
    const [f,a,v] = site.operandPcs.map(pc=>p.instructions.find(i=>i.pc===pc));
    if (!insn || !f || !a || !v || insn.opcode!==Opcode.CALL || insn.b!==3 || insn.c!==1 ||
        f.pc+f.width !== a.pc || a.pc >= v.pc || v.pc+v.width !== insn.pc ||
        f.a!==insn.a || (f.opcode!==Opcode.GETIMPORT && f.opcode!==Opcode.GETGLOBAL) ||
        a.a!==insn.a+1 || (a.opcode!==Opcode.LOADK && a.opcode!==Opcode.LOADKX) ||
        v.opcode!==Opcode.CONCAT || v.a!==insn.a+2 || v.c!==v.b+1) return false;
    const name = p.constants[f.constantIndex ?? -1], label = p.constants[a.constantIndex ?? -1];
    const first = call.args[0];
    return label?.kind==="string" && first?.kind==="literal" && label.value===first.value &&
      call.callee.kind === "identifier" &&
      (name?.kind==="string" && name.value===call.callee.name ||
       name?.kind==="import" && name.path.length===1 && name.path[0]===call.callee.name);
  };
  const stagedRepeats = (s:Statement):void => {
    if (s.kind !== "numeric-for") return;
    const ss=s.body.statements;
    for (let index=0; index+1<ss.length; index++) {
      const repeat=ss[index], next=ss[index+1];
      if (repeat?.kind!=="repeat" || next?.kind!=="compound-assign" || next.op!==".." ||
          next.target.kind!=="identifier" || next.value.kind!=="identifier") continue;
      const grown=owners.get(next.target);
      if (!grown || grown.captured || owners.get(next.value)!==grown) continue;
      for (const item of repeat.body.statements) {
        const call=item.kind==="expression-stmt"?item.expression:undefined;
        if (call?.kind!=="call" || call.open || call.inlineForIdentity || call.preserveBoundary ||
            call.callee.kind!=="identifier" || owners.has(call.callee) ||
            call.args.length!==2 || call.args[0]?.kind!=="literal" || typeof call.args[0].value!=="string" ||
            !isConcat(call.args[1]) || !isConcat(call.args[1].right) || !native(call)) continue;
        const leaves:Expression[]=[];
        const peel=(e:Expression)=>{if(isConcat(e)){peel(e.left);peel(e.right);}else leaves.push(e);};
        peel(call.args[1]);
        if (leaves.length<4 || !leaves.some(e=>owners.get(e)===grown)) continue;
        const callee=reserve("consume"), argument=reserve("text");
        staged.set(item,{kind:"do",body:block([
          {kind:"local",names:[callee],values:[call.callee]},
          {kind:"local",names:[argument],values:[call.args[1]]},
          {kind:"expression-stmt",expression:{...call,callee:ident(callee),args:[call.args[0],ident(argument)],evaluation:undefined}},
        ])});
      }
    }
  };
  const scan=(node:unknown):void=>{
    if (!node || typeof node!=="object") return;
    if (Array.isArray(node)) {node.forEach(scan);return;}
    const record=node as {kind?:string};
    if (record.kind==="numeric-for") stagedRepeats(node as Statement);
    Object.values(node).forEach(scan);
  };
  scan(ast.body);
  if (!staged.size) return ast;
  const commit=(node:unknown):void=>{
    if (!node || typeof node!=="object") return;
    if (Array.isArray(node)) {node.forEach(commit);return;}
    if ((node as {kind?:string}).kind==="block") {
      const body=node as Block;
      body.statements=body.statements.map(s=>staged.get(s)??s);
    }
    Object.values(node).forEach(commit);
  };
  commit(ast.body);
  return ast;
}
