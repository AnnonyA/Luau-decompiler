import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression} from "../ast/Ast.js";
import {forEachChildExpression,rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** A native forward branch can default the incoming parameter and move it
 * back to the very same slot. Do not emit a new same-spelled local for
 * that update, or merge a real local/parameter whose scope differs. */
export function recoverNativeParameterDefaults(ast:Chunk,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const reads=new Map<object,LexicalBinding|null>();
  const owners=new Map<object,LexicalBinding>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)owners.set(b.declaration,b);
    for(const {node} of b.reads){
      const prior=reads.get(node);
      reads.set(node,prior===undefined||prior===b?b:null);
    }
  }
  const hasFunction=(value:Expression,depth=0):boolean=>{
    if(depth>32||value.kind==="function-expr")return true;
    let found=false;
    forEachChildExpression(value,child=>{if(!found)found=hasFunction(child,depth+1);});
    return found;
  };
  const body=rewriteBlocks(ast.body,(b,isFunction)=>{
    const first=b.statements[0];
    if(!isFunction||first?.kind!=="local"||first.names.length!==1||first.values.length!==1||
      !first.definition?.debugName||first.debugDeclaration||first.types?.some(Boolean))return b;
    const value=first.values[0];
    if(value?.kind!=="binary"||value.op!=="or"||value.left.kind!=="identifier"||
      value.right.kind!=="table"||hasFunction(value.right))return b;
    const formal=reads.get(value.left),local=owners.get(first),func=formal?.declaration;
    const def=first.definition,p=raw.prototypes[def.prototypeId];
    if(!p||!formal||!local||formal.name!==local.name||formal.name!==def.debugName||
      formal.scope.statements[0]!==first||formal.captured||formal.writes.length||formal.reads.length!==1||
      formal.declarationIndex===undefined||(func?.kind!=="function-decl"&&func?.kind!=="function-expr"))return b;
    const slot=formal.declarationIndex+(func.kind==="function-decl"&&func.name.includes(":")?1:0);
    if(slot!==def.register||slot>=p.numParams)return b;
    const site=p.instructions.findIndex(i=>i.pc===def.pc);
    if(site<3)return b;
    const [entry,jump,fallback,finish]=p.instructions.slice(site-3,site+1);
    const oneRange=p.locals.filter(l=>l.register===slot&&l.startPc<=finish!.pc&&l.endPc>entry!.pc);
    if(oneRange.length!==1||oneRange[0]!.startPc!==0||oneRange[0]!.endPc<=finish!.pc||
      oneRange[0]!.name!==def.debugName||
      entry?.opcode!==Opcode.MOVE||entry.b!==slot||entry.a===slot||
      jump?.opcode!==Opcode.JUMPIF||jump.a!==entry.a||jump.jumpTarget!==finish?.pc||
      (fallback?.opcode!==Opcode.NEWTABLE&&fallback?.opcode!==Opcode.DUPTABLE)||fallback.a!==entry.a||
      finish?.opcode!==Opcode.MOVE||finish.a!==slot||finish.b!==entry.a)return b;
    return {...b,statements:[{kind:"assign",targets:[ident(formal.name)],values:[value]},...b.statements.slice(1)]};
  });
  return body===ast.body?ast:{...ast,body};
}
