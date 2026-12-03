import type {Chunk,LocalDeclaration,TableExpression} from '../ast/Ast.js';
import {analyzeBindings, type LexicalBinding, type Reference} from '../analysis/Bindings.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule, Prototype} from '../decode/Prototype.js';
import {parallelLocalDefinitions} from './DebugDeclarations.js';
import {buildControlFlowGraph} from '../cfg/ControlFlowGraph.js';
import type {LocalDebugInfo} from '../decode/Prototype.js';
import {debugNameAt,isValidIdentifier} from './Naming.js';

interface Rename {
  binding: LexicalBinding;
  next: string;
  write(name: string): void;
}

/** Internal SSA names must start unique. Once all structural and lifetime
 * passes are finished, restore exact debug spellings where reusing a name
 * leaves every declaration, captured cell, use and write bound as before. */
/** An open list initializer has no ordinary MOVE definition at the start
 * of its debug range. That range opens on SETLIST, not NEWTABLE. */
export function nativeVarargTableLabel(p:Prototype,pc:number,slot:number):string|undefined {
  if(!p.isVararg||!p.lineInfo)return;
  const i=p.instructions.findIndex(x=>x.pc===pc);
  if(i<0)return;
  const [alloc,load,store]=p.instructions.slice(i,i+3);
  if(alloc?.opcode!==Opcode.NEWTABLE||alloc.a!==slot||
    load?.opcode!==Opcode.GETVARARGS||load.a!==slot+1||load.b!==0||
    store?.opcode!==Opcode.SETLIST||store.a!==slot||store.b!==load.a||store.c!==0||store.aux!==1||
    p.instructions.some(x=>x.jumpTarget!==undefined&&x.jumpTarget>alloc.pc&&x.jumpTarget<=store.pc)) return;
  const opening=store.pc+store.width;
  const live=p.locals.filter(l=>l.register===slot&&l.startPc<=opening&&opening<l.endPc);
  if(live.length===1&&live[0]!.startPc===opening&&isValidIdentifier(live[0]!.name))return live[0]!.name;
}

function bareVarargTable(d:LocalDeclaration):TableExpression|undefined {
  const t=d.values[0];
  if(d.names.length===1&&d.values.length===1&&t?.kind==='table'&&t.nativeTableSite&&
    t.fields.length===1&&!t.fields[0]?.name&&!t.fields[0]?.key&&t.fields[0]?.value.kind==='vararg')return t;
}

export function restoreDebugShadowNames(ast: Chunk, module?: BytecodeModule, original?: BytecodeModule): Chunk {
  const pending: unknown[] = [ast.body];
  const canCheckFormals = !!module?.prototypes.some(proto => proto.numParams > 0 && proto.locals.some(local => local.startPc === 0));
  const canCheckDefinitions = !!original?.prototypes.some(proto => proto.lineInfo && proto.locals.length);
  let candidate = false, budget = 45_000;
  while (pending.length > 0 && budget-- > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    const node = value as {kind?:string; name?:string; names?:string[]; params?:string[]; definition?:{debugName?:string};
      slotDefinitions?:LocalDeclaration['slotDefinitions']; nativeIteratorName?:string; nativeIteratorNames?:Array<string|undefined>};
    if (node.kind === 'local' && (suffixed(node.names?.[0], node.definition?.debugName) ||
        canCheckDefinitions && (node.definition?.debugName !== undefined && node.definition.debugName !== node.names?.[0] ||
        node.slotDefinitions?.some((d,i)=>d?.debugName!==undefined&&d.debugName!==node.names?.[i]))) ||
        canCheckFormals && (node.kind === 'function-decl' || node.kind === 'function-expr') &&
        node.params?.some(name => /[0-9]$/.test(name))) {
      candidate = true;
      break;
    }
    if(canCheckDefinitions&&node.kind==='local'&&bareVarargTable(node as LocalDeclaration)){
      candidate=true;
      break;
    }
    if (node.kind==='numeric-for'&&suffixed(node.name,node.nativeIteratorName) ||
        node.kind==='generic-for'&&node.nativeIteratorNames?.some((name,i)=>suffixed(node.names?.[i],name))) {
      candidate=true;
      break;
    }
    if (canCheckDefinitions && node.kind==='local' && (node.names?.length??0)>1 &&
        node.names?.some(name=>/[0-9]$/.test(name))) {
      candidate=true;
      break;
    }
    for (const child of Object.values(value)) pending.push(child);
  }
  if (!candidate) return ast;
  const baseline = analyzeBindings(ast.body);
  if (baseline.bindings.length > 1500) return ast;
  const changes: Rename[] = [];
  let opaqueTypes: Set<string> | undefined;
  const types = (): Set<string> => {
    if (opaqueTypes) return opaqueTypes;
    opaqueTypes=new Set();
    const nodes:unknown[]=[ast.body];
    let budget=90_000;
    while(nodes.length){
      if(--budget===0){opaqueTypes.add("*");break;}
      const n=nodes.pop();
      if(!n||typeof n!=="object")continue;
      for(const [key,value] of Object.entries(n)){
        if(["types","paramTypes","returnType","genericParams","varargType"].includes(key)){
          for(const t of Array.isArray(value)?value:[value])if(typeof t==="string")
            for(const name of t.match(/[A-Za-z_]\w*/g)??[])opaqueTypes.add(name);
        }else nodes.push(value);
      }
    }
    return opaqueTypes;
  };
  const childAtSite = new Map<number,Map<number,Prototype>>();
  function childAt(ownerId: number, pc: number): Prototype|undefined {
    if (!module) return;
    let lanes = childAtSite.get(ownerId);
    if (!lanes) {
      const owner = module.prototypes[ownerId];
      if (!owner) return;
      lanes = new Map();
      for (const insn of owner.instructions) {
        const constant = insn.opcode === Opcode.DUPCLOSURE ? owner.constants[insn.d] : undefined;
        const child = constant?.kind === 'closure' ? constant.protoId
          : insn.opcode === Opcode.NEWCLOSURE ? owner.childProtoIds[insn.d] : undefined;
        const proto = child === undefined ? undefined : module.prototypes[child];
        if (proto) lanes.set(insn.pc,proto);
      }
      childAtSite.set(ownerId,lanes);
    }
    return lanes.get(pc);
  }
  // The final structural/name passes can replace a perfectly valid source
  // stem (e.g. a loop's original start bound) with a scratch role. To restore
  // a *different* stem, demand the original writer and precise raw lexical
  // opening, rather than using the normalized slot or an unrelated string.
  const rawProto=(id:number)=>original?.prototypes[id];
  const producers = new Map<number,Map<number,Prototype['instructions'][number]>>();
  function exactNativeDefinition(definition: {prototypeId:number;pc:number;register:number;debugName?:string}|undefined):boolean {
    if (!definition?.debugName || !original) return false;
    const proto=original.prototypes[definition.prototypeId];
    if(!proto?.lineInfo)return false;
    let index=producers.get(proto.id);
    if(!index){index=new Map(proto.instructions.map(i=>[i.pc,i]));producers.set(proto.id,index);}
    const writer=index.get(definition.pc);
    if(!writer?.defs.includes(definition.register))return false;
    const opened=writer.pc+writer.width;
    const candidates=proto.locals.filter(l=>l.register===definition.register&&l.startPc<=opened&&l.endPc>opened);
    return candidates.length===1&&candidates[0]!.startPc===opened&&candidates[0]!.name===definition.debugName;
  }
  const parallel = new Map<number,ReadonlyMap<string,LocalDebugInfo>>();
  function exactNativeGroup(decl:LocalDeclaration,slot:number):string|undefined {
    const proof=decl.debugDeclaration, def=decl.slotDefinitions?.[slot];
    if(!proof||!def?.debugName||def.prototypeId!==proof.prototypeId||def.register!==proof.register+slot||
      decl.slotDefinitions?.length!==decl.names.length||decl.names.length!==decl.values.length)return;
    const p=original?.prototypes[proof.prototypeId];
    if(!p?.lineInfo)return;
    let writer=parallel.get(p.id);
    if(!writer){writer=parallelLocalDefinitions(p,buildControlFlowGraph(p));parallel.set(p.id,writer);}
    const local=writer.get(`${def.pc}:${def.register}`);
    if(local?.name===def.debugName&&local.startPc===proof.startPc&&local.endPc===proof.endPc)return local.name;
  }
  const tuples = new Map<LocalDeclaration,Array<string>|undefined>();
  function exactNativeTuple(decl:LocalDeclaration):Array<string>|undefined {
    if(tuples.has(decl))return tuples.get(decl);
    const value=decl.values.length===1?decl.values[0]:undefined;
    const site=value?.kind==='call'||value?.kind==='method-call'?value.evaluation:undefined;
    const source=site&&original?.prototypes[site.ownerProtoId];
    let result:Array<string>|undefined;
    if(site&&source?.lineInfo){
      const at=module?.prototypes[site.ownerProtoId]?.instructions.find(i=>i.pc===site.pc);
      const real=at&&source.instructions.find(i=>i.pc===(at.originalPc??at.pc));
      if(real?.call&&real.a===at?.a&&real.call.resultCount===decl.names.length){
        const opening=real.pc+real.width;
        const slots=decl.names.map((_,i)=>source.locals.filter(l=>l.register===real.a+i&&l.startPc<=opening&&l.endPc>opening));
        if(slots.every(s=>s.length===1&&s[0]!.startPc===opening&&s[0]!.endPc===slots[0]![0]!.endPc))
          result=slots.map(s=>s[0]!.name);
      }
    }
    tuples.set(decl,result);
    return result;
  }
  for (const binding of baseline.bindings) {
    const decl = binding.declaration;
    let original: string|undefined;
    let set: ((name: string)=>void)|undefined;
    let exactOrigin = false;
    const index = binding.declarationIndex;
    if (decl.kind === 'local' && index === 0 && decl.names.length === 1 &&
        !decl.syntheticLoopTail && !decl.values.some(v=>v.kind==='function-expr')) {
      original = decl.definition?.debugName;
      exactOrigin = exactNativeDefinition(decl.definition);
      if(!original&&decl.values.length===1){
        const table=bareVarargTable(decl),site=table?.nativeTableSite;
        const p=site&&rawProto(site.ownerProtoId);
        const label=p&&site?nativeVarargTableLabel(p,site.pc,site.register):undefined;
        if(label&&!["*",label,binding.name].some(name=>types().has(name))){
          original=label;
          exactOrigin=true;
        }
      }
      set = name => { decl.names[0] = name; };
    } else if (decl.kind==='local' && index!==undefined && decl.names.length>1 && !decl.syntheticLoopTail &&
        !decl.values.some(v=>v.kind==='function-expr') && decl.slotDefinitions) {
      original=exactNativeGroup(decl,index);
      exactOrigin=original!==undefined;
      if(exactOrigin)set=name=>{decl.names[index]=name;};
    } else if (decl.kind==='local' && index!==undefined && decl.names.length>1 && !decl.syntheticLoopTail) {
      original=exactNativeTuple(decl)?.[index];
      exactOrigin=original!==undefined;
      if(exactOrigin)set=name=>{decl.names[index]=name;};
    } else if ((decl.kind === 'function-decl' || decl.kind === 'function-expr') &&
        binding.scope === decl.body && index !== undefined && decl.creationSite) {
      const proto = childAt(decl.creationSite.ownerProtoId,decl.creationSite.pc);
      const implicit = decl.kind === 'function-decl' && decl.name.includes(':') ? 1 : 0;
      if (proto?.numParams !== decl.params.length + implicit) continue;
      original = debugNameAt(proto,index+implicit,0);
      set = name => { decl.params[index] = name; };
    }
    if (decl.kind==='numeric-for' && binding.scope===decl.body && decl.nativeIteratorName) {
      original=decl.nativeIteratorName;
      if(suffixed(binding.name,original) && !["*",original,binding.name].some(n=>types().has(n)))
        set=name=>{decl.name=name;};
    } else if (decl.kind==='generic-for' && binding.scope===decl.body && index!==undefined &&
               decl.nativeIteratorNames?.length===decl.names.length) {
      original=decl.nativeIteratorNames[index];
      if(original && suffixed(binding.name,original) && !["*",original,binding.name].some(n=>types().has(n)))
        set=name=>{decl.names[index]=name;};
    }
    if (!set || !original || binding.name===original || !isValidIdentifier(original) ||
        (!exactOrigin && !suffixed(binding.name,original))) continue;
    // Authentic local names may coexist with a global in a different
    // lexical lane. Do not do this for merely suffix-matched hints or
    // for opaque type annotations we cannot include in the binding graph.
    if (baseline.globals.has(original) && (!exactOrigin ||
        ["*",original,binding.name].some(n=>types().has(n)))) continue;
    changes.push({binding,next:original!,write(name) {
      set(name);
      for (const ref of [...binding.reads,...binding.writes]) {
        if (ref.declarationRoot && ref.statement.kind === 'function-decl') {
          const separator = ref.statement.name.search(/[.:]/);
          ref.statement.name = name + (separator < 0 ? '' : ref.statement.name.slice(separator));
        } else {
          ref.node.name = name;
        }
      }
    }});
    if (changes.length >= 96) break;
  }
  // The per-binding reference maps compare object identity, not spelling.
  // A function-declaration target path is represented by a fresh synthetic
  // identifier in each analysis; its statement is the persistent identity.
  const refKey = (r: Reference): object => r.declarationRoot ? r.statement : r.node;
  function equivalent(): boolean {
    const current = analyzeBindings(ast.body);
    if (baseline.bindings.length !== current.bindings.length ||
        current.globals.size!==baseline.globals.size || [...baseline.globals].some(n=>!current.globals.has(n)) ||
        current.globalWrites.size!==baseline.globalWrites.size || [...baseline.globalWrites].some(n=>!current.globalWrites.has(n))) return false;
    for (let i=0;i<baseline.bindings.length;i++) {
      const a = baseline.bindings[i]!, b = current.bindings[i]!;
      if (a.declaration !== b.declaration || a.declarationIndex !== b.declarationIndex ||
          a.scope !== b.scope || a.captured !== b.captured ||
          a.reads.length !== b.reads.length || a.writes.length !== b.writes.length ||
          a.reads.some((r,index)=>refKey(r)!==refKey(b.reads[index]!)) ||
          a.writes.some((r,index)=>refKey(r)!==refKey(b.writes[index]!))) return false;
    }
    return true;
  }
  let checks = 20;
  function apply(list: Rename[]): void {
    if (list.length === 0 || --checks < 0) return;
    for (const item of list) item.write(item.next);
    if (equivalent()) return;
    for (const item of list) item.write(item.binding.name);
    if (list.length > 1) {
      const half = list.length >>> 1;
      apply(list.slice(0,half));
      apply(list.slice(half));
    }
  }
  apply(changes);
  return ast;
}

function suffixed(current: string|undefined, original: string|undefined): boolean {
  return !!current && !!original && current.startsWith(original) &&
    /^[2-9]\d*$|^1\d+$/.test(current.slice(original.length));
}
