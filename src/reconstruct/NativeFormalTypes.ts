import type {Chunk, FunctionDeclaration, FunctionExpression} from '../ast/Ast.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule, Prototype} from '../decode/Prototype.js';

const primitives = new Map([[0,'nil'],[1,'boolean'],[2,'number'],[3,'string'],[6,'thread'],[9,'buffer']]);

/** Function type payloads describe formal slots, not source alias spellings,
 * generic arguments, return types, runtime guards or value types. Only emit
 * primitive names which the artifact itself explicitly distinguishes. */
export function nativeFormalTypes(proto: Prototype, version: number): Array<string|undefined>|undefined {
  const bytes = proto.typeInfo;
  if (!bytes || !proto.numParams || version < 1 || version > 3) return;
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
  let length = bytes.length;
  if (version !== 1) {
    const size = boundedVarint(), upvals = boundedVarint(), locals = boundedVarint();
    if (size === undefined || upvals === undefined || locals === undefined ||
        cursor + size + upvals + locals * 4 > bytes.length) return;
    length = size;
  }
  if (length !== proto.numParams+2 || bytes[cursor] !== 5 || bytes[cursor+1] !== proto.numParams) return;
  const result = Array.from(bytes.subarray(cursor+2,cursor+length), tag => {
    const primitive = primitives.get(tag & 0x7f);
    return primitive && (tag & 0x80) && primitive !== 'nil' ? primitive+'?' : primitive;
  });
  return result.some(Boolean) ? result : undefined;
}

/** Presentation only; keep the signature tags out of optimization proofs. */
export function annotateNativeFormals(ast: Chunk, module: BytecodeModule): Chunk {
  const types = new Map(module.prototypes.flatMap((p) => {
    const hints = nativeFormalTypes(p,module.typesVersion);
    return hints ? [[p.id,hints] as const] : [];
  }));
  if (!types.size) return ast;
  const byOwner = new Map<number, Map<number, number>>();
  function hintsAt(node: FunctionDeclaration|FunctionExpression): Array<string|undefined>|undefined {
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
      const hints = hintsAt(node);
      const offset = node.kind === 'function-decl' && node.name.includes(':') ? 1 : 0;
      if (hints?.length === node.params.length+offset) {
        for (let i=0;i<node.params.length;i++) {
          const type = hints[i+offset];
          if (type && !node.paramTypes?.[i]) {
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
