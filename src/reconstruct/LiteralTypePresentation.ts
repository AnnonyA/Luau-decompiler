import type {Chunk} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {nativeTypes} from "../decode/TypeSignatures.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** A literal already shows its primitive type. Keep useful inferred types
 * elsewhere; do not imply a redundant annotation was present in the source.
 * Retain annotations where original wire records may document a local type,
 * including records with unfamiliar tags or data we cannot decode. */
export function omitRedundantLiteralTypes(ast:Chunk,module:BytecodeModule):Chunk{
  const maybeWireLocals=new Map<number,boolean>();
  for(const proto of module.prototypes){
    const raw=normalizationSource(proto),wire=raw.typeInfo?.length?nativeTypes(raw,module.typesVersion):undefined;
    maybeWireLocals.set(raw.id,!!raw.typeInfo?.length&&(!wire||wire.localRecordCount!==0));
  }
  const unknownOwnerCouldBeTyped=[...maybeWireLocals.values()].some(Boolean);
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const statements=b.statements.map(s=>{
      if(s.kind!=="local"||!s.types?.some(Boolean))return s;
      const owner=s.definition?.prototypeId??s.debugDeclaration?.prototypeId;
      if(owner===undefined?unknownOwnerCouldBeTyped:maybeWireLocals.get(owner)!==false)return s;
      let touched=false;
      const types=s.types.map((ty,i)=>{
        const init=s.values[i];
        if(!init||init.kind!=="literal"||init.value===null)return ty;
        const primitive=typeof init.value;
        if((primitive==="number"||primitive==="string"||primitive==="boolean")&&ty===primitive){
          touched=true;return undefined;
        }
        return ty;
      });
      if(!touched)return s;
      changed=true;return {...s,types:types.some(Boolean)?types:undefined};
    });
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
