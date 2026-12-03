import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";

type Table = Extract<Expression,{kind:"table"}>;

/** Recover a vararg-list iterator and restore native order of nearby empty
 * allocations: a pending constructor must not drift past the callee lookup. */
export function recoverNativeGenericVararg(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const active = new Set(raw.prototypes.filter(p=>p.isVararg && p.instructions.some(i=>
    i.opcode===Opcode.FORGPREP_INEXT||i.opcode===Opcode.FORGPREP)).map(p=>p.id));
  if (!active.size) return ast;
  const {bindings,globalWrites}=analyzeBindings(ast.body);
  if (globalWrites.has("ipairs")) return ast;
  const owners=new Map<Expression,LexicalBinding>();
  for (const b of bindings) for (const r of b.reads) owners.set(r.node,b);
  const tableDecl=(s:Statement | undefined):Table | undefined =>
    s?.kind==="local" && s.names.length===1 && s.values.length===1 && s.values[0]?.kind==="table" ? s.values[0] : undefined;
  for (const list of bindings) {
    const body=list.scope.statements, rawList=list.declaration;
    const table=rawList.kind==="local" ? tableDecl(rawList) : undefined;
    if (!table?.nativeTableSite || table.fields.length!==1 || table.fields[0]?.value.kind!=="vararg" ||
        table.fields[0].name || table.fields[0].key || list.captured || list.writes.length || list.reads.length!==1) continue;
    const id=table.nativeTableSite.ownerProtoId;
    const p=raw.prototypes[id], norm=normalized.prototypes[id];
    if (!p || !norm || !active.has(id)) continue;
    const read=list.reads[0]!;
    const loop=read.statement;
    if (read.scope!==list.scope || loop.kind!=="generic-for" || loop.iterators.length!==1) continue;
    const call=loop.iterators[0];
    if (call?.kind!=="call" || call.open || call.preserveBoundary || call.evaluation?.ownerProtoId!==id ||
        call.args.length!==1 || call.args[0]!==read.node) continue;
    const alias=owners.get(call.callee), declaration=alias?.declaration;
    if (!alias || alias.scope!==list.scope || alias.captured || alias.writes.length || alias.reads.length!==1 ||
        declaration?.kind!=="local" || declaration.names.length!==1 || declaration.values.length!==1 ||
        declaration.definition?.prototypeId!==id || declaration.definition.debugName ||
        declaration.debugDeclaration || declaration.values[0]?.kind!=="identifier" ||
        declaration.values[0].name!=="ipairs" || owners.has(declaration.values[0])) continue;
    const at=body.indexOf(declaration), join=body.indexOf(loop);
    if (at<0 || body[at+1]!==rawList || join<at+2 || join-at>8) continue;
    const origin=(pc:number)=>{
      const i=norm.instructions.find(i=>i.pc===pc);
      return i?.originalPc??i?.pc;
    };
    const target=origin(call.evaluation.pc), birth=origin(table.nativeTableSite.pc);
    const lookup=declaration.definition.pc;
    const start=p.instructions.findIndex(i=>i.pc===lookup);
    if (start<0) continue;
    const [load,make,vararg,fill,invoke,prep]=p.instructions.slice(start,start+6);
    const name=load&&p.constants[load.constantIndex??-1];
    const specialized=load?.opcode===Opcode.GETIMPORT&&name?.kind==="import"&&
      name.path.length===1&&name.path[0]==="ipairs"&&prep?.opcode===Opcode.FORGPREP_INEXT;
    const ordinary=load?.opcode===Opcode.GETGLOBAL&&name?.kind==="string"&&
      name.value==="ipairs"&&prep?.opcode===Opcode.FORGPREP;
    if (!load||(!specialized&&!ordinary)||
        make?.opcode!==Opcode.NEWTABLE || make.pc!==birth || make.a!==load.a+1 || make.a!==table.nativeTableSite.register ||
        vararg?.opcode!==Opcode.GETVARARGS || vararg.b!==0 ||
        fill?.opcode!==Opcode.SETLIST || fill.a!==make.a || fill.b!==vararg.a || fill.c!==0 || fill.aux!==1 ||
        (invoke?.opcode!==Opcode.CALL && invoke?.opcode!==Opcode.CALLFB) ||
        invoke.pc!==target || invoke.a!==load.a || invoke.b!==2 || invoke.c!==4 ||
        !prep || prep.a!==invoke.a ||
        p.locals.some(l=>(l.register===load.a||l.register===make.a)&&l.startPc<=invoke.pc&&l.endPc>load.pc)) continue;
    const allocations=body.slice(at+2,join).map(s=>{
      const t=tableDecl(s);
      if (!t?.nativeTableSite || t.fields.length || t.nativeTableSite.ownerProtoId!==id) return;
      const at=origin(t.nativeTableSite.pc);
      const found=p.instructions.findIndex(i=>i.pc===at);
      const i=p.instructions[found];
      if (found<0 || found>=start || i?.opcode!==Opcode.NEWTABLE || i.a!==t.nativeTableSite.register ||
          i.b!==0 || i.c!==0 || i.aux!==0) return;
      return {s,found};
    });
    if (allocations.some(a=>!a)) continue;
    const ordered=allocations.flatMap(a=>a?[a]:[]).sort((a,b)=>a.found-b.found);
    if (ordered.some((a,n)=>a.found!==start-ordered.length+n)) continue;
    const begin=p.instructions[start-ordered.length]!.pc;
    if (p.instructions.some(i=>(i.pc<begin||i.pc>=prep.pc) &&
      i.jumpTarget!==undefined && i.jumpTarget>begin && i.jumpTarget<=prep.pc)) continue;
    body.splice(at,join-at+1,...ordered.map(a=>a.s),
      {...loop,iterators:[{...call,callee:declaration.values[0],args:[table]}]});
  }
  return ast;
}
