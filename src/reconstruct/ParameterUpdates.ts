import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type CompoundOperator,type Expression,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

const operators = new Map<Opcode,CompoundOperator>([
  [Opcode.ADD,"+"],[Opcode.ADDK,"+"],[Opcode.SUB,"-"],[Opcode.SUBK,"-"],
  [Opcode.MUL,"*"],[Opcode.MULK,"*"],[Opcode.DIV,"/"],[Opcode.DIVK,"/"],
  [Opcode.MOD,"%"],[Opcode.MODK,"%"],
]);

/** Recover assignments into an original formal when a native register is
 * overwritten by its own value. SSA may legitimately name the result as a
 * fresh local; the parameter still owns that slot in the source. Refuse any
 * old live reads, captures, shadows or non-lexical declaration-root uses. */
export function recoverParameterUpdates(ast:Chunk,module:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding|null>();
  const functionOf=new Map<Block,Block>();
  const stack:Array<[unknown,Block]>=[[ast.body,ast.body]];
  while(stack.length){
    const [value,owner]=stack.pop()!;
    if(!value||typeof value!=="object")continue;
    const node=value as Block|Expression|Statement;
    if(node.kind==="function-decl"||node.kind==="function-expr"){
      stack.push([node.body,node.body]);continue;
    }
    if(node.kind==="block")functionOf.set(node,owner);
    for(const child of Object.values(value))if(child&&typeof child==="object")stack.push([child,owner]);
  }
  const namesByFunction=new Map<Block,Map<string,number>>();
  for(const b of bindings){
    const owner=functionOf.get(b.scope)!;
    const names=namesByFunction.get(owner)??new Map<string,number>();
    names.set(b.name,(names.get(b.name)??0)+1);namesByFunction.set(owner,names);
    for(const {node} of b.reads)owners.set(node,owners.has(node)?null:b);
  }
  const sites=new Map<number,Map<number,ReturnType<typeof normalizationSource>["instructions"][number]>>();
  const updates=new Map<object,object>();
  for(const value of bindings){
    const s=value.declaration;
    if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||!s.definition||
       s.debugDeclaration||value.captured||value.writes.length||!value.reads.length||
       value.reads.some(read=>read.declarationRoot||owners.get(read.node)!==value)) continue;
    const expr=s.values[0]!;
    if(expr.kind!=="binary"||expr.left.kind!=="identifier"||expr.right.kind==="vararg")continue;
    const formal=owners.get(expr.left),fn=formal?.declaration;
    if(!formal||!fn||(fn.kind!=="function-decl"&&fn.kind!=="function-expr")||
       formal.scope!==fn.body||value.scope!==fn.body||formal.declarationIndex===undefined||
       formal.captured||formal.writes.length||formal.reads.length!==1||
       namesByFunction.get(fn.body)?.get(formal.name)!==1||fn.kind==="function-decl"&&fn.name.includes(":")) continue;
    const {prototypeId,pc,register,debugName}=s.definition;
    const proto=module.prototypes[prototypeId],raw=proto&&normalizationSource(proto);
    if(!raw||register!==formal.declarationIndex||raw.numParams!==fn.params.length||raw.isVararg!==fn.isVararg||
       debugName!==undefined&&debugName!==formal.name)continue;
    if(raw.locals.some(local=>local.register===register&&local.startPc>0&&local.startPc<=pc&&local.endPc>pc))continue;
    if(!sites.has(prototypeId))sites.set(prototypeId,new Map(raw.instructions.map(op=>[op.pc,op])));
    const op=sites.get(prototypeId)!.get(pc);
    if(!op||op.a!==register||op.b!==register||operators.get(op.opcode)!==expr.op)continue;
    const next:Statement={kind:"compound-assign",target:ident(formal.name),op:expr.op as CompoundOperator,value:expr.right};
    updates.set(s,next);
    for(const read of value.reads)updates.set(read.node,ident(formal.name));
  }
  // Visit the children of a rewritten statement as well: another accepted
  // parameter update may supply its right-hand operand.
  function apply<T>(value:T):T{
    if(!value||typeof value!=="object")return value;
    const node=updates.get(value)??value;
    if(Array.isArray(node))return node.map(child=>apply(child)) as T;
    return Object.fromEntries(Object.entries(node).map(([key,child])=>[key,apply(child)])) as T;
  }
  return updates.size?apply(ast):ast;
}
