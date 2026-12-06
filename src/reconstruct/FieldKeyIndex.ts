import type { Expression, TableField } from "../ast/Ast.js";

export function literalFieldName(field: TableField): string | undefined {
  return field.name ?? (field.key?.kind === "literal" && typeof field.key.value === "string" ? field.key.value : undefined);
}

export function sameFieldKey(left: TableField, right: TableField): boolean {
  const leftName = literalFieldName(left);
  const rightName = literalFieldName(right);
  if (leftName !== undefined && rightName !== undefined) {
    return leftName === rightName;
  }
  if (left.key && right.key) {
    return expressionsEqual(left.key, right.key);
  }
  return false;
}

export function expressionsEqual(left: Expression, right: Expression): boolean {
  if (left.kind === "identifier" && right.kind === "identifier") {
    return left.name === right.name;
  }
  if (left.kind === "literal" && right.kind === "literal") {
    // A key reconstructed from a bytecode string constant may be represented
    // by distinct AST nodes even though both point at the same table field.
    return Object.is(left.value, right.value);
  }
  return left === right;
}

const negativeZero = Symbol("negative zero field key");
type ExpressionKey = Expression | number | bigint | boolean | null | typeof negativeZero;

/** Earliest equal key in an append-only constructor. A list entry or
 * effectful value can be the first match and must not be skipped. */
export class FieldKeyIndex {
  private next = 0;
  private ambiguous = false;
  private readonly names = new Map<string, number>();
  private readonly identifiers = new Map<string, number>();
  private readonly keys = new Map<ExpressionKey, number>();

  first(fields: readonly TableField[], query: TableField): number | undefined {
    if (this.ambiguous || (query.name !== undefined && query.key)) return undefined;
    for (; this.next < fields.length; this.next++) {
      const field = fields[this.next]!;
      // An entry carrying both spellings can match by name or by key
      // depending on the query. Keep the exact pairwise rule in that case.
      if (field.name !== undefined && field.key) {
        this.ambiguous = true;
        return undefined;
      }
      this.keyPosition(field, this.next);
    }
    return this.keyPosition(query) ?? -1;
  }

  private keyPosition(field: TableField, insert?: number): number | undefined {
    const name = literalFieldName(field);
    if (name !== undefined) return first(this.names, name, insert);
    const key = field.key;
    if (!key) return undefined;
    if (key.kind === "identifier") return first(this.identifiers, key.name, insert);
    if (key.kind === "literal") {
      // String literals already use the name partition. Unlike Map,
      // expressionsEqual distinguishes -0 from +0 (but matches NaN).
      const value = key.value as Exclude<typeof key.value, string>;
      return first(this.keys, Object.is(value, -0) ? negativeZero : value, insert);
    }
    return first(this.keys, key, insert);
  }
}

function first<K>(map: Map<K, number>, key: K, insert?: number): number | undefined {
  const found = map.get(key);
  if (found === undefined && insert !== undefined) map.set(key, insert);
  return found;
}
