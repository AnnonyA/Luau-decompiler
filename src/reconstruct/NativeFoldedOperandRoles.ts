import {analyzeBindings, replaceReferences} from "../analysis/Bindings.js";
import {ident, type Chunk, type Expression, type FunctionDeclaration, type FunctionExpression} from "../ast/Ast.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule, Prototype} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

function numberAt(proto:Prototype, insn:DecodedInstruction|undefined):number|undefined {
  if (insn?.opcode === Opcode.LOADN) return insn.d;
  if (insn?.opcode !== Opcode.LOADK && insn?.opcode !== Opcode.LOADKX && insn?.opcode !== Opcode.JUMPXEQKN) return;
  const value = proto.constants[insn.constantIndex ?? -1];
  return value?.kind === "number" && Number.isFinite(value.value) ? value.value : undefined;
}
type Fn = FunctionDeclaration|FunctionExpression;
type Site = {proto:Prototype; closure:DecodedInstruction; index:number; child:Prototype};
type RootNumber = {name:string; value:number; startPc:number; endPc:number; register:number; position:number};

/** Replace only native-proven use sites of optimized, immutable numeric captures.
 * The source name, value and register come from independent original metadata;
 * equality and scalar-argument roles come from the original instruction stream. */
export function restoreNativeFoldedOperandRoles(ast:Chunk, raw:BytecodeModule, normalized:BytecodeModule):Chunk {
  const root=ast.body, main=raw.prototypes[raw.mainProtoId];
  if (raw.typesVersion<2 || !main?.locals.length) return ast;
  const rootedNames=new Set(main.locals.map(l=>l.name));
  const foldedSlots=new Map<number,number[]>();
  for (const proto of raw.prototypes) {
    if (!proto.numUpvalues || proto.upvalueNames.length!==proto.numUpvalues ||
        !proto.upvalueNames.some(name=>rootedNames.has(name))) continue;
    const types=nativeUpvalueTypes(proto,raw.typesVersion);
    if (!types || types.length!==proto.numUpvalues) continue;
    const unused=new Set<number>();
    for (let i=0;i<types.length;i++) if (types[i]===2 && rootedNames.has(proto.upvalueNames[i]!)) unused.add(i);
    if (!unused.size) continue;
    for (const i of proto.instructions) {
      if (i.opcode===Opcode.GETUPVAL || i.opcode===Opcode.SETUPVAL) unused.delete(i.b);
      if (i.capture?.type===CaptureType.UPVAL) unused.delete(i.capture.source);
    }
    if (unused.size) foldedSlots.set(proto.id,[...unused]);
  }
  if (!foldedSlots.size) return ast;
  const rawIndices = new Map<number,Map<number,number>>();
  const normalizedIndices = new Map<number,Map<number,number>>();
  const rawIndex=(p:Prototype,pc:number)=>{
    let positions=rawIndices.get(p.id);
    if (!positions) { positions=new Map(p.instructions.map((i,n)=>[i.pc,n])); rawIndices.set(p.id,positions); }
    return positions.get(pc);
  };
  const originalPc=(owner:number,pc:number)=>{
    let positions=normalizedIndices.get(owner);
    if (!positions) {
      positions=new Map(normalized.prototypes[owner]?.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
      normalizedIndices.set(owner,positions);
    }
    return positions.get(pc);
  };
  const site=(fn:Fn):Site|undefined=>{
    const hint=fn.creationSite, proto=hint&&raw.prototypes[hint.ownerProtoId];
    if (!hint||!proto) return;
    const pc=originalPc(proto.id,hint.pc), index=pc===undefined?undefined:rawIndex(proto,pc);
    if (index===undefined) return;
    const closure=proto.instructions[index]!;
    const constant=proto.constants[closure.constantIndex??-1];
    const id=closure.opcode===Opcode.NEWCLOSURE?proto.childProtoIds[closure.d]:
      closure.opcode===Opcode.DUPCLOSURE&&constant?.kind==="closure"?constant.protoId:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    if (child) return {proto,closure,index,child};
  };
  const positions=new Map(root.statements.map((s,i)=>[s,i]));
  const {bindings}=analyzeBindings(root);
  const names=new Map<string,number>(), referenceIds=new Map<object,number>();
  for (const [id,binding] of bindings.entries()) {
    names.set(binding.name,(names.get(binding.name)??0)+1);
    for (const ref of binding.reads) referenceIds.set(ref.node,id);
  }
  const scopeByName=new Map<string,typeof main.locals>();
  for (const scope of main.locals) {
    const found=scopeByName.get(scope.name);
    if (found) found.push(scope); else scopeByName.set(scope.name,[scope]);
  }
  const numbers=new Map<string,RootNumber>();
  for (const b of bindings) {
    if (b.scope!==root || names.get(b.name)!==1 || b.writes.length || b.declaration.kind!=="local" ||
        b.declarationIndex===undefined) continue;
    const decl=b.declaration, at=b.declarationIndex, position=positions.get(decl);
    if (position===undefined || decl.names.length!==decl.values.length) continue;
    const init=decl.values[at], def=decl.slotDefinitions?.[at]??(decl.names.length===1?decl.definition:undefined);
    if (init?.kind!=="literal" || typeof init.value!=="number" || def?.prototypeId!==main.id || def.debugName!==b.name) continue;
    const writerIndex=rawIndex(main,def.pc), writer=writerIndex===undefined?undefined:main.instructions[writerIndex];
    if (!writer || writer.a!==def.register || !Object.is(numberAt(main,writer),init.value)) continue;
    const scopes=(scopeByName.get(b.name)??[]).filter(s=>s.register===writer.a&&s.startPc===writer.pc+writer.width);
    if (scopes.length!==1) continue;
    const {startPc,endPc,register}=scopes[0]!;
    numbers.set(b.name,{name:b.name,value:init.value,startPc,endPc,register,position});
  }
  if (!numbers.size) return ast;
  const finalWrites=new Map<number,DecodedInstruction[]>();
  for (const writer of main.instructions) {
    const written=writer.defs.length?writer.defs:writer.capture?.type===CaptureType.REF?[writer.capture.source]:[];
    for (const reg of written) {
      const list=finalWrites.get(reg);
      if (list) list.push(writer); else finalWrites.set(reg,[writer]);
    }
  }
  type Folded = {n:RootNumber; slot:number};
  const replacements=new Map<object,object>();
  const apply=(fn:Fn, state:Site, topPc:number, topPosition:number)=>{
    const {proto,closure,index,child}=state;
    const slots=foldedSlots.get(child.id);
    if (!slots) return;
    const captures=proto.instructions.slice(index+1,index+1+child.numUpvalues);
    if (captures.length!==child.numUpvalues || captures.some(c=>c.opcode!==Opcode.CAPTURE)) return;
    const byValue=new Map<string,Folded[]>();
    const key=(n:number)=>Object.is(n,-0)?"-0":String(n);
    const packet=new Map<number,DecodedInstruction>();
    let packetStart=closure.pc;
    if (proto!==main) {
      for (let j=index-1;j>=0&&index-j<=8;j--) {
        const i=proto.instructions[j]!;
        if (numberAt(proto,i)===undefined || i.defs.length!==1 || packet.has(i.a)) break;
        packet.set(i.a,i);
        packetStart=i.pc;
      }
      if (packet.size && proto.instructions.some(i=>i.jumpTarget!==undefined &&
          i.jumpTarget>packetStart && i.jumpTarget<=closure.pc)) return;
    }
    for (const slot of slots) {
      const cap=captures[slot]?.capture, n=numbers.get(child.upvalueNames[slot]!);
      if (!n || cap?.type!==CaptureType.VAL || n.position>=topPosition || n.startPc>topPc || topPc>=n.endPc ||
          finalWrites.get(n.register)?.some(i=>i.pc>=n.startPc&&i.pc<n.endPc)) continue;
      if (proto===main ? cap.source!==n.register : !Object.is(numberAt(proto,packet.get(cap.source)),n.value)) continue;
      const value=key(n.value), list=byValue.get(value), folded={n,slot};
      if (list) list.push(folded); else byValue.set(value,[folded]);
    }
    if (!byValue.size) return;

    const uses=new Map<number, {operand:Expression;role:string}[]>();
    const parameterBindings=new Map<number,number>();
    for (const [id,binding] of bindings.entries())
      if (binding.declaration===fn && binding.declarationIndex!==undefined)
        parameterBindings.set(binding.declarationIndex,id);
    const stack:unknown[]=[fn.body];
    let budget=48000;
    while (stack.length) {
      if (--budget<0) return;
      const node=stack.pop();
      if (!node||typeof node!=="object") continue;
      const e=node as Expression;
      if (e.kind==="function-expr"||(node as Fn).kind==="function-decl") continue;
      let operand:Expression|undefined, role:string|undefined;
      if (e.kind==="binary" && (e.op==="=="||e.op==="~=") && e.right.kind==="literal" && e.right.nativeNumberTestSite?.ownerProtoId===child.id) {
        const i=rawIndex(child,e.right.nativeNumberTestSite.pc), insn=i===undefined?undefined:child.instructions[i];
        if (insn?.opcode===Opcode.JUMPXEQKN && insn.a<child.numParams && e.left.kind==="identifier" &&
            parameterBindings.has(insn.a) && referenceIds.get(e.left)===parameterBindings.get(insn.a) &&
            typeof e.right.value==="number" &&
            Object.is(numberAt(child,insn),e.right.value)) {
          operand=e.right;
          role="parameter:"+insn.a;
        }
      } else if (e.kind==="call" && e.evaluation?.ownerProtoId===child.id && e.args.length===1 &&
                 e.callee.kind==="identifier" && referenceIds.has(e.callee)) {
        const arg=e.args[0]!, p=e.evaluation.operandPcs[1];
        const lp=p===undefined?undefined:originalPc(child.id,p), cp=originalPc(child.id,e.evaluation.pc);
        const li=lp===undefined?undefined:rawIndex(child,lp), ci=cp===undefined?undefined:rawIndex(child,cp);
        const load=li===undefined?undefined:child.instructions[li], call=ci===undefined?undefined:child.instructions[ci];
        if (load && call?.opcode===Opcode.CALL && call.call?.argumentCount===1 && load.a===call.a+1 &&
            arg.kind==="literal" && typeof arg.value==="number" && Object.is(numberAt(child,load),arg.value)) {
          operand=arg;
          role="scalar-call:"+referenceIds.get(e.callee);
        }
      }
      if (operand?.kind==="literal" && typeof operand.value==="number" && role) {
        const matches=byValue.get(key(operand.value));
        if (matches?.length===1) {
          const slot=matches[0]!.slot, previous=uses.get(slot), use={operand,role};
          if (previous) previous.push(use); else uses.set(slot,[use]);
        }
      }
      for (const child of Object.values(node)) stack.push(child);
    }
    for (const entries of byValue.values()) if (entries.length===1) {
      const {n,slot}=entries[0]!, reads=uses.get(slot);
      if (!reads?.length || reads.some(r=>r.role!==reads[0]!.role)) continue;
      for (const read of reads) replacements.set(read.operand,ident(n.name));
    }
  };

  const pending = root.statements.map((node,position)=>({node:node as unknown, owner:main.id, topPc:undefined as number|undefined,position}));
  let budget=180000;
  while (pending.length) {
    if (--budget<0) return ast;
    const item=pending.pop()!, node=item.node;
    if (!node||typeof node!=="object") continue;
    let {owner,topPc}=item;
    const fn=node as Fn;
    if (fn.kind==="function-decl" || fn.kind==="function-expr") {
      const state=site(fn);
      if (!state || state.proto.id!==owner) continue;
      if (owner===main.id) topPc=state.closure.pc;
      if (topPc!==undefined) apply(fn,state,topPc,item.position);
      owner=state.child.id;
    }
    for (const child of Object.values(node)) pending.push({...item,node:child,owner,topPc});
  }
  return replacements.size ? replaceReferences(ast,replacements) : ast;
}
