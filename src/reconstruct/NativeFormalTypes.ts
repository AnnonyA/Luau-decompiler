import {analyzeBindings} from '../analysis/Bindings.js';
import type {Chunk, FunctionDeclaration, FunctionExpression, LocalDeclaration} from '../ast/Ast.js';
import {Opcode} from '../decode/Opcode.js';
import {lookupRobloxService} from './roblox-api-facts.js';
import type {BytecodeModule, Prototype} from '../decode/Prototype.js';

const primitives = new Map([[0,'nil'],[1,'boolean'],[2,'number'],[3,'string'],
  [4,'{ [any]: any }'],[5,'(...any) -> ...any'],[6,'thread'],[7,'userdata'],[8,'vector'],[9,'buffer'],[15,'any']]);

interface NativeLocalType {
  tag: number;
  register: number;
  start: number;
  end: number;
}
interface NativeTypes {
  formals: Uint8Array;
  hasLiveTypeRecords: boolean;
  upvalues?: Uint8Array;
  locals?: NativeLocalType[];
}

function nativeTypes(proto: Prototype, version: number): NativeTypes|undefined {
  const bytes = proto.typeInfo;
  if (version === 1) return {formals: bytes ?? new Uint8Array(), hasLiveTypeRecords: false};
  if (version !== 2 && version !== 3) return;
  if (!bytes?.length) return {formals:new Uint8Array(), hasLiveTypeRecords:false};
  let cursor = 0;
  function boundedVarint(): number|undefined {
    let n = 0;
    for (let i=0;i<5;i++) {
      const byte = bytes?.[cursor++];
      if (byte === undefined || (i===4 && (byte & 0x7f)>15)) return;
      n += (byte & 0x7f) * 2 ** (7*i);
      if (byte < 128) return n;
    }
    return;
  }
  const size = boundedVarint(), upvals = boundedVarint(), locals = boundedVarint();
  if (size === undefined || upvals === undefined || locals === undefined ||
      (upvals && upvals !== proto.numUpvalues) ||
      cursor + size + upvals + locals * 4 > bytes.length) return;
  const formals = bytes.subarray(cursor,cursor+size);
  const upvalues = bytes.subarray(cursor+size,cursor+size+upvals);
  cursor += size + upvals;
  const ranges: NativeLocalType[] = [];
  for (let i=0;i<locals;i++) {
    const tag = bytes[cursor++], reg = bytes[cursor++], start = boundedVarint(), length = boundedVarint();
    if (tag === undefined || reg === undefined || reg >= proto.maxStackSize || start === undefined ||
        length === undefined || start+length > proto.code.length) return;
    ranges.push({tag,register:reg,start,end:start+length});
  }
  if (cursor !== bytes.length) return;
  return {formals,hasLiveTypeRecords:upvals+locals>0,upvalues,locals:ranges};
}

export function nativeUpvalueTypes(proto: Prototype, version: number): Uint8Array | undefined {
  return nativeTypes(proto, version)?.upvalues;
}

/** Function type payloads describe formal slots, not source alias spellings,
 * generic arguments, return types, runtime guards or value types. Only emit
 * primitive names which the artifact itself explicitly distinguishes. */
export function nativeFormalTypes(proto: Prototype, version: number): Array<string|undefined>|undefined {
  const bytes = nativeTypes(proto,version)?.formals;
  if (!bytes || !proto.numParams) return;
  const cursor = 0, length = bytes.length;
  if (length !== proto.numParams+2 || bytes[cursor] !== 5 || bytes[cursor+1] !== proto.numParams) return;
  const result = Array.from(bytes.subarray(cursor+2,cursor+length), tag => {
    return sourceType(tag);
  });
  return result.some(Boolean) ? result : undefined;
}

function sourceType(tag: number): string|undefined {
  const primitive = primitives.get(tag & 0x7f);
  if (!primitive || !(tag & 0x80) || primitive === 'nil' || primitive === 'any') return primitive;
  return (tag & 0x7f) === 5 ? '('+primitive+')?' : primitive+'?';
}

// A structural tag does not distinguish different record/indexer shapes or
// closure arities. Keep a richer compatible annotation reconstructed from
// local uses. Check optionality separately so it cannot weaken a native tag.
function sameStructuralKind(type: string, nativeType: string): boolean {
  let richer = type.trim();
  const optional = richer.endsWith('?');
  if (optional !== nativeType.endsWith('?')) return false;
  if (optional) richer = richer.slice(0,-1).trim();
  if (nativeType.startsWith('{')) {
    if (!richer.startsWith('{') || !richer.endsWith('}')) return false;
    let depth = 0;
    for (let i=0;i<richer.length;i++) {
      const code = richer[i];
      if (code === '{') depth++;
      if (code === '}' && --depth === 0) return i === richer.length-1;
    }
  }
  return false;
}

/** Presentation only; keep the signature tags out of optimization proofs. */
export function annotateNativeFormals(ast: Chunk, module: BytecodeModule, raw = module): Chunk {
  // A real upvalue/live-range type record establishes that the compiler
  // collected type metadata for the whole chunk. In this mode a known empty
  // signature is evidence too: inferred annotations would invent type tags.
  // Serialized local ranges are given in original instruction positions,
  // not the compacted CFG's code length. Only closure-site positions use
  // the layout employed during reconstruction.
  const records = raw.prototypes.map(p => nativeTypes(p,raw.typesVersion));
  const collectedTypes = records.some(record => record?.hasLiveTypeRecords);
  const types = new Map(raw.prototypes.flatMap<readonly [number,{hints:Array<string|undefined>; absent:boolean}]>((p,i) => {
    const hints = nativeFormalTypes(p,raw.typesVersion);
    if (hints) return [[p.id,{hints,absent:false}] as const];
    if (collectedTypes && records[i]?.formals.length === 0)
      return [[p.id,{hints:new Array<string|undefined>(p.numParams),absent:true}] as const];
    return [];
  }));
  if (!types.size) return ast;
  const byOwner = new Map<number, Map<number, number>>();
  function hintsAt(node: FunctionDeclaration|FunctionExpression) {
    const site = node.creationSite;
    if (!site) return;
    let mapping = byOwner.get(site.ownerProtoId);
    if (!mapping) {
      const proto = module.prototypes[site.ownerProtoId];
      if (!proto) return;
      mapping = new Map();
      for (const insn of proto.instructions) {
        if (insn.opcode === Opcode.NEWCLOSURE) {
          const child = proto.childProtoIds[insn.d];
          if (child !== undefined && types.has(child)) mapping.set(insn.pc,child);
        } else if (insn.opcode === Opcode.DUPCLOSURE) {
          const constant = proto.constants[insn.d];
          if (constant?.kind === 'closure' && types.has(constant.protoId)) mapping.set(insn.pc,constant.protoId);
        }
      }
      byOwner.set(site.ownerProtoId,mapping);
    }
    const child = mapping.get(site.pc);
    return child !== undefined ? types.get(child) : undefined;
  }
  function visit(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const node = value as FunctionDeclaration|FunctionExpression;
    if (node.kind === 'function-expr' || node.kind === 'function-decl') {
      const evidence = hintsAt(node);
      const hints = evidence?.hints;
      let offset = node.kind === 'function-decl' && node.name.includes(':') ? 1 : 0;
      const receiverType = hints?.[0];
      // Luau's colon syntax cannot spell an annotated receiver. Keep the
      // existing self binding and slot, but use the equivalent dotted form if
      // the exact creation site proves a nondefault receiver tag. The VM's
      // compiler already supplies the table tag for a native colon receiver.
      if (node.kind === 'function-decl' && !node.local && offset === 1 &&
          hints?.length === node.params.length + 1 && receiverType && receiverType !== 'any' && receiverType !== '{ [any]: any }' &&
          !node.params.includes('self')) {
        node.name = node.name.replace(':', '.');
        node.params = ['self', ...node.params];
        node.paramTypes = [receiverType, ...(node.paramTypes ?? [])];
        offset = 0;
      }
      if (evidence?.absent && hints?.length === node.params.length+offset) {
        delete node.paramTypes;
      } else if (hints?.length === node.params.length+offset) {
        for (let i=0;i<node.params.length;i++) {
          const type = hints[i+offset];
          // Prefer the bytecode's explicit tag over a use-site guess.
          const existing = node.paramTypes?.[i];
          if (type && (!existing || !sameStructuralKind(existing,type))) {
            node.paramTypes ??= [];
            node.paramTypes[i] = type;
          }
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(ast);
  return ast;
}

/** Preserve native type tags for captured locals and omit inferred
 * annotations that contradict an explicit any tag. Match writer provenance in raw (not laid-out)
 * bytecode; a name can be shadowed and a register can have many lifetimes. */
export function preserveNativeCapturedLocals(ast: Chunk, module: BytecodeModule, normalized = module): void {
  const ranges = new Map<number, Map<number,NativeLocalType[]>>();
  for (const p of module.prototypes) {
    const locals = nativeTypes(p,module.typesVersion)?.locals;
    if (!locals?.length) continue;
    const byReg = new Map<number,NativeLocalType[]>();
    for (const slot of locals) {
      const entries = byReg.get(slot.register);
      if (entries) entries.push(slot);
      else byReg.set(slot.register,[slot]);
    }
    ranges.set(p.id,byReg);
  }
  if (!ranges.size) return;
  const captured = new Map<LocalDeclaration,Set<number>>();
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  const cleanRobloxEnvironment = !globalWrites.has('game') && !['getfenv','setfenv','_G'].some(name=>globals.has(name));
  const shadowedGame = new Set(bindings.filter(binding=>binding.name==='game').flatMap(binding=>binding.reads.map(r=>r.node)));
  for (const binding of bindings) {
    if (!binding.captured || binding.declaration.kind !== 'local' || binding.declarationIndex===undefined) continue;
    const found=captured.get(binding.declaration);
    if(found) found.add(binding.declarationIndex);
    else captured.set(binding.declaration,new Set([binding.declarationIndex]));
  }
  const callResultOwner = (value: LocalDeclaration['values'][number] | undefined) => {
    if (value?.kind !== 'call' && value?.kind !== 'method-call') return;
    const site = value.evaluation;
    if (!site || value.open) return;
    const laidOut = normalized.prototypes[site.ownerProtoId]?.instructions.find(i => i.pc === site.pc);
    const origin = laidOut && module.prototypes[site.ownerProtoId]?.instructions
      .find(i => i.pc === (laidOut.originalPc ?? laidOut.pc));
    if (laidOut?.opcode !== Opcode.CALL || origin?.opcode !== Opcode.CALL ||
        origin.c !== 2 || laidOut.c !== 2 || origin.a !== laidOut.a) return;
    const live = ranges.get(site.ownerProtoId)?.get(origin.a)?.filter(range =>
      range.start <= origin.pc && origin.pc + origin.width < range.end);
    if (live?.length !== 1) return;
    return {prototypeId:site.ownerProtoId, register:origin.a, pc:origin.pc};
  };
  function visit(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const node = value as LocalDeclaration;
    if (node.kind === 'local' && (node.types || captured.has(node))) {
      for (let i=0;i<node.names.length;i++) {
        if (!node.types?.[i] && !captured.get(node)?.has(i)) continue;
        const definition = node.slotDefinitions?.[i] ?? (node.names.length===1 ? node.definition : undefined);
        const value = node.names.length === node.values.length ? node.values[i] : undefined;
        const site = value?.kind === 'table' ? value.nativeTableSite : undefined;
        // Re-materializing a named initializer can leave only its call
        // provenance. A fixed scalar result still identifies the native
        // writer; a variadic or parallel result cannot be mapped this way.
        const owner = definition ?? (site ? {prototypeId:site.ownerProtoId,register:site.register,pc:site.pc} : undefined)
          ?? (captured.get(node)?.has(i) ? callResultOwner(value) : undefined);
        if (!owner) continue;
        const matches = ranges.get(owner.prototypeId)?.get(owner.register)
          ?.filter(range=>range.start<=owner.pc && owner.pc<range.end);
        if (matches?.length!==1) continue;
        const tag=matches[0]!.tag, existing=node.types?.[i];
        if (tag===15) {
          // The generic compiler doesn't know Roblox's DataModel environment.
          // Keep a proven service annotation, never one from a shadowed
          // receiver, overridden environment or unknown service string.
          const service = value?.kind==='method-call' && value.name==='GetService' &&
            value.object.kind==='identifier' && value.object.name==='game' && !shadowedGame.has(value.object) &&
            value.args.length===1 && value.args[0]?.kind==='literal' && typeof value.args[0].value==='string'
            ? lookupRobloxService(value.args[0].value) : undefined;
          const exactSourceSlot = module.prototypes[owner.prototypeId]?.locals.some(local=>
            local.register===owner.register && local.startPc < matches[0]!.end && local.endPc > owner.pc);
          // g1 has no local names, but a captured binding still has its raw
          // definition and a unique live slot here. A service annotation would
          // turn the compiler's any capture into userdata at recompile time.
          const isCaptured = captured.get(node)?.has(i) === true;
          if (node.types && !(cleanRobloxEnvironment && !exactSourceSlot && !isCaptured && service && existing===service))
            node.types[i]=undefined;
        } else if (captured.get(node)?.has(i)) {
          const recovered=sourceType(tag);
          if (recovered && (!existing || (!sameStructuralKind(existing,recovered) && (tag&0x7f)!==7))) {
            node.types ??= [];
            node.types[i]=recovered;
          }
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(ast);
}
