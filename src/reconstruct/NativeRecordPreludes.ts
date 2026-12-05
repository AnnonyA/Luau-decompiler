import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement, TableField } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";
import { isValidIdentifier } from "./Naming.js";

type Local = Extract<Statement, {kind:"local"}>;
type FnDecl = Extract<Statement, {kind:"function-decl"}>;
type FnExpr = Extract<Expression, {kind:"function-expr"}>;
const scalar = (s: Statement | undefined): s is Local => s?.kind === "local" &&
  s.names.length === 1 && s.values.length === 1 && !s.slotDefinitions;
const ownerIndex = (bindings: LexicalBinding[]) => {
  const map = new Map<object, LexicalBinding>();
  for (const b of bindings) for (const use of [...b.reads,...b.writes]) {
    const at = use.declarationRoot ? use.statement : use.node;
    const previous=map.get(at);
    if (previous && previous!==b) return undefined;
    map.set(at,b);
  }
  return map;
};

/** One native reserved record with a cacheable capture-free field can be
 * reconstructed before its later consumer-side evaluation packet.
 * Match native allocation, creation, field store and callee lookup in the
 * original owner. Never move a field inferred from its spelling alone. */
export function recoverNativeRecordPreludes(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  if (!raw.prototypes.some(p => p.instructions.some(i => i.opcode === Opcode.DUPTABLE) &&
      p.instructions.some(i => i.opcode === Opcode.DUPCLOSURE))) return ast;
  const indices = new Map<number,{raw:Map<number,number>;normalized:Map<number,number>;targets:Set<number>;dupCounts:Map<number,number>}>();
  function tryOne(): boolean {
    const {bindings}=analyzeBindings(ast.body), names=ownerIndex(bindings);
    if (!names) return false;
    let parents: Map<object,object|null> | undefined, parentBudgetExhausted=false;
    function onlyProtectedCalls(owner:LexicalBinding, removed:FnDecl):boolean {
      if (parentBudgetExhausted) return false;
      if (!parents) {
        parents=new Map();
        const pending:Array<[object,object]>= [[ast.body,ast]];
        let budget=100000;
        while (pending.length) {
          if (--budget<0) {parentBudgetExhausted=true;return false;}
          const [node,parent]=pending.pop()!;
          if (parents.has(node)) {parents.set(node,null);continue;}
          parents.set(node,parent);
          for (const child of Object.values(node)) if (child && typeof child==="object") pending.push([child,node]);
        }
      }
      for (const read of owner.reads) {
        if (read.declarationRoot && read.statement===removed) continue;
        let operand=parents.get(read.node) as Expression | null | undefined;
        if (operand?.kind!=="property" || operand.object!==read.node) return false;
        let consumer=parents.get(operand) as Expression | null | undefined;
        while (consumer?.kind==="paren" && consumer.expression===operand) {
          operand=consumer;
          consumer=parents.get(operand) as Expression | null | undefined;
        }
        if (consumer?.kind!=="call" || consumer.callee!==operand || !consumer.preserveBoundary ||
            consumer.inlineForIdentity) return false;
      }
      return true;
    }
    for (const owner of bindings) {
      const decl=owner.declaration, statements=owner.scope.statements;
      if (decl.kind !== "local" || !scalar(decl) || owner.captured || owner.writes.length) continue;
      const table=decl.values[0];
      if (table?.kind !== "table" || table.fields.length > 1 || !table.nativeTableSite) continue;
      const site=table.nativeTableSite, at=statements.indexOf(decl), s=statements[at+1], receive=statements[at+2];
      if (at<2 || s?.kind !== "function-decl" || s.local || !s.creationSite ||
          s.creationSite.ownerProtoId!==site.ownerProtoId || !s.closureIdentity ||
          s.closureIdentity.captureCount !== 0 || receive?.kind !== "expression-stmt" || receive.expression.kind !== "call") continue;
      const prefix=owner.name+".", field=s.name.startsWith(prefix)?s.name.slice(prefix.length):"";
      if (!field || !isValidIdentifier(field) || names.get(s)!==owner) continue;
      const call=receive.expression, callee=names.get(call.callee), snapshot=callee?.declaration;
      if (!call.evaluation || call.evaluation.ownerProtoId!==site.ownerProtoId || !callee ||
          callee.scope!==owner.scope || callee.captured || callee.writes.length || callee.reads.length!==1 ||
          snapshot?.kind!=="local" || !scalar(snapshot) || !snapshot.definition ||
          snapshot.debugDeclaration || snapshot.definition.debugName ||
          snapshot.definition.prototypeId !== site.ownerProtoId) continue;
      const from=statements.indexOf(snapshot), global=snapshot.values[0];
      if (from<0 || at-from<2 || at-from>6 || global?.kind!=="identifier" || names.has(global) || global.name===owner.name ||
          statements.slice(from+1,at).some(x=>!scalar(x) || !x.definition ||
            x.definition.prototypeId!==site.ownerProtoId || x.definition.pc<=snapshot.definition!.pc)) continue;
      const id=site.ownerProtoId, p=raw.prototypes[id], n=normalized.prototypes[id];
      if (!p || !n || p.maxStackSize>205) continue;
      let map=indices.get(id);
      if (!map) {
        const dupCounts=new Map<number,number>();
        for (const op of p.instructions) if (op.opcode===Opcode.DUPCLOSURE)
          dupCounts.set(op.d,(dupCounts.get(op.d)??0)+1);
        map={raw:new Map(p.instructions.map((op,i)=>[op.pc,i])),
          normalized:new Map(n.instructions.map(op=>[op.pc,op.originalPc??op.pc])),
          targets:new Set(p.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget])),dupCounts};
        indices.set(id,map);
      }
      const i=map.raw.get(site.pc), callPc=map.normalized.get(call.evaluation.pc);
      const invoke=callPc===undefined?undefined:p.instructions[map.raw.get(callPc)??-1];
      if (i===undefined || !invoke || invoke.opcode!==Opcode.CALL && invoke.opcode!==Opcode.CALLFB) continue;
      const [reserve,create,store]=p.instructions.slice(i,i+3);
      const load=p.instructions[i+(table.fields.length?5:3)];
      if (reserve?.opcode!==Opcode.DUPTABLE || reserve.a!==site.register ||
          create?.opcode!==Opcode.DUPCLOSURE || create.pc!==map.normalized.get(s.creationSite.pc) ||
          map.dupCounts.get(create.d)!==1 || create.d!==s.closureIdentity.constantIndex ||
          store?.opcode!==Opcode.SETTABLEKS || store.a!==create.a || store.b!==reserve.a ||
          !load || load.pc!==snapshot.definition.pc || load.a!==snapshot.definition.register ||
          invoke.a!==load.a || load.a<=reserve.a || invoke.pc<=load.pc ||
          [create,store,load].some(op=>map!.targets.has(op.pc))) continue;
      const template=p.constants[reserve.d], label=p.constants[store.constantIndex??-1], closure=p.constants[create.d];
      const calleeName=p.constants[load.constantIndex??-1], member=closure?.kind==="closure"?raw.prototypes[closure.protoId]:undefined;
      if (template?.kind!=="table" || template.keys.length!==1+table.fields.length || template.keys[0]!==store.constantIndex ||
          label?.kind!=="string" || label.value!==field || !member || member.id!==s.closureIdentity.childProtoId ||
          member.debugName!==field || member.numUpvalues || member.numParams!==s.params.length ||
          member.isVararg!==s.isVararg ||
          !(load.opcode===Opcode.GETGLOBAL&&calleeName?.kind==="string"&&calleeName.value===global.name ||
            load.opcode===Opcode.GETIMPORT&&calleeName?.kind==="import"&&calleeName.path.length===1&&calleeName.path[0]===global.name) ||
          lineAt(p,store.pc)===undefined || lineAt(p,load.pc)===lineAt(p,store.pc)) continue;

      let additional: TableField | undefined, removedRead: Expression | undefined;
      let begin=from;
      if (table.fields.length) {
        // The first closure field was allocated before the second field's
        // imported lookup. Inline its staged alias only if its original
        // GETIMPORT/SETTABLEKS slots, path, and template key all agree.
        const retained=table.fields[0]!, aliasUse=retained.value;
        const binding=names.get(aliasUse), alias=statements[from-1];
        const aliased=alias?.kind==="local"?alias.values[0]:undefined;
        const property=aliased?.kind==="property" && aliased.object.kind==="identifier" ? aliased : undefined;
        const read=p.instructions[i+3], write=p.instructions[i+4];
        const path=p.constants[read?.constantIndex??-1], key=p.constants[write?.constantIndex??-1];
        if (!retained.name || retained.name===field || retained.key || !isValidIdentifier(retained.name) ||
            aliasUse.kind!=="identifier" || !binding || binding.declaration!==alias ||
            binding.captured || binding.writes.length || binding.reads.length!==1 ||
            !scalar(alias) || alias.debugDeclaration || alias.definition?.debugName || !property ||
            names.has(property.object) || read?.opcode!==Opcode.GETIMPORT ||
            write?.opcode!==Opcode.SETTABLEKS || write.a!==read.a || write.b!==reserve.a ||
            write.constantIndex!==template.keys[1] || key?.kind!=="string" || key.value!==retained.name ||
            path?.kind!=="import" || path.path.length!==2 || path.path[1]!==property.name ||
            property.object.kind!=="identifier" || path.path[0]!==property.object.name ||
            map.targets.has(read.pc) || map.targets.has(write.pc) ||
            p.locals.some(l=>l.register===read.a&&l.startPc<=write.pc&&l.endPc>read.pc)) continue;
        additional={name:retained.name,value:property};
        removedRead=aliasUse;
        begin=from-1;
      }
      // A literal imported/closed function field can become visible to
      // Luau's optimizer after recovery. Do not introduce a new inline
      // activation at any consumer of a nonvariadic field or import.
      if ((additional || !member.isVararg) && !onlyProtectedCalls(owner,s)) continue;
      const prepareEnd=invoke.pc;
      if (statements.slice(from+1,at).some(x=>scalar(x) && x.definition!.pc>=prepareEnd)) continue;
      const {kind:_,local:__,name:___,...rest}=s as FnDecl;
      const fn:FnExpr={...rest,kind:"function-expr",debugName:field};
      const original=statements.slice(begin,at+2), restOfPacket=original.slice(from-begin,-2);
      decl.values[0]={...table,fields:[{name:field,value:fn},...(additional?[additional]:[])]};
      statements.splice(begin,original.length,decl,...restOfPacket);
      const after=ownerIndex(analyzeBindings(ast.body).bindings);
      const same=(before:LexicalBinding,next:LexicalBinding)=>before.name===next.name &&
        before.declarationIndex===next.declarationIndex && (before.declaration===s?fn:before.declaration)===next.declaration;
      const valid=!!after&&[...names].every(([node,b])=>{
        if (node===s || node===removedRead) return !after.has(node);
        const a=after.get(node);
        return !!a&&same(b,a);
      })&&[...after.keys()].every(key=>names.has(key));
      if (valid) return true;
      statements.splice(begin,restOfPacket.length+1,...original);
      decl.values[0]=table;
    }
    return false;
  }
  // Avoid an unbounded whole-chunk rebinding loop in very large owners.
  let recovered=0;
  while (recovered<18 && tryOne()) recovered++;
  return recovered ? {...ast} : ast;
}
