import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,CompoundOperator,Expression,Statement} from "../ast/Ast.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

const ops=new Set<string>(["+","-","*","/","//","%","^",".."]);
const unparen=(v:Expression):Expression=>v.kind==="paren"?unparen(v.expression):v;

/** A native compound lvalue reads the same snapshotted receiver and key
 * for both the old-value lookup and the eventual write. Only unambiguous
 * lexical atoms can be joined this way; globals and dynamic duplicate
 * evaluations of a property, subscript, key or receiver are not equivalent. */
export function recoverIndexedCompounds(ast:Chunk,module:BytecodeModule):Chunk{
  let interesting=false;
  rewriteBlocks(ast.body,b=>{interesting||=b.statements.some(s=>s.kind==="assign"&&s.targets.length===1&&
    s.targets[0]?.kind==="index"&&s.values.length===1&&s.values[0]?.kind==="binary");return b;});
  if(!interesting)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const read=new Map<object,LexicalBinding|null>(),decls=new Map<object,LexicalBinding>();
  for(const binding of bindings){
    const d=binding.declaration;
    if(d.kind==="local"&&d.names.length===1)decls.set(d,binding);
    for(const {node} of binding.reads)read.set(node,read.has(node)&&read.get(node)!==binding?null:binding);
  }
  const same=(a:Expression,b:Expression):boolean=>{
    a=unparen(a);b=unparen(b);
    if(a.kind==="identifier"&&b.kind==="identifier"){
      // Native compound assignment can read mutable local target cells
      // again at write time, while ordinary assignment may snapshot
      // them before runtime lookup/RHS effects. Never conflate those.
      const slot=read.get(a);
      return !!slot&&slot===read.get(b)&&slot.writes.length===0;
    }
    return a.kind==="literal"&&b.kind==="literal"&&Object.is(a.value,b.value);
  };
  const sourceScratch=(definition:{prototypeId:number;pc:number;register:number})=>{
    const proto=module.prototypes[definition.prototypeId],raw=proto&&normalizationSource(proto);
    if(!proto||!raw?.locals.length)return false;
    const op=proto.instructions.find(i=>i.pc===definition.pc);
    const native=raw.instructions.find(i=>i.pc===(op?.originalPc??definition.pc));
    if(!native||!native.defs.includes(definition.register))return false;
    const at=native.pc+native.width;
    return !raw.locals.some(l=>l.register===definition.register&&l.startPc<=at&&l.endPc>at);
  };
  const body=rewriteBlocks(ast.body,b=>{
    const rows:Statement[]=[];
    let changed=false;
    for(const current of b.statements){
      if(current.kind!=="assign"||current.targets.length!==1||current.values.length!==1){
        rows.push(current);continue;
      }
      const target=current.targets[0]!,value=unparen(current.values[0]!);
      const previous=value.kind==="binary"?unparen(value.left):undefined;
      if(target.kind!=="index"||value.kind!=="binary"||!ops.has(value.op)||previous?.kind!=="index"||
         !same(target.table,previous.table)||!same(target.key,previous.key)){
        rows.push(current);continue;
      }
      let object=target.table,key=target.key;
      const prior=rows.at(-1);
      // An anonymous staging local feeds exactly the two native target
      // reads. Merge its lookup only when it is already immediately
      // before the first evaluation slot. Source-authored locals keep
      // their scope; do not change what a key expression observes.
      if(prior?.kind==="local"&&prior.names.length===1&&prior.values.length===1&&prior.definition&&
         !prior.definition.debugName&&!prior.debugDeclaration&&object.kind==="identifier"&&previous.table.kind==="identifier"){
        const slot=decls.get(prior),init=unparen(prior.values[0]!);
        if(slot?.scope===b&&!slot.captured&&!slot.writes.length&&slot.reads.length===2&&
           slot.reads.every(r=>r.statement===current&&(r.node===object||r.node===previous.table))&&
           (init.kind==="property"||init.kind==="index")&&sourceScratch(prior.definition)&&
           // The new key evaluation is still after the initializer. If
           // this very scratch binding is the key, it cannot be removed.
           (key.kind!=="identifier"||read.get(key)!==slot)){
          rows.pop();object=init;
        }
      }
      rows.push({kind:"compound-assign",target:{...target,table:object,key},
        op:value.op as CompoundOperator,value:value.right});
      changed=true;
    }
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
