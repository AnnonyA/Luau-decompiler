import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

/** A register alias can require a private snapshot while disassembling two
 * writes. Combine only a complete lexical exchange; an authored temp,
 * externally observed value, table index or name resolved as a global keeps
 * its original construction and observation order. */
export function recoverPrivateParallelSwaps(ast:Chunk):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding|null>(), declarations=new Map<object,LexicalBinding>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.syntheticValueSnapshot)declarations.set(b.declaration,b);
    for(const {node} of [...b.reads,...b.writes]){
      const prior=owners.get(node);
      owners.set(node,prior===undefined||prior===b?b:null);
    }
  }
  if(!declarations.size)return ast;
  const body=rewriteBlocks(ast.body,b=>{
    const statements:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const temp=b.statements[i]!,first=b.statements[i+1],second=b.statements[i+2];
      if(temp.kind==="local"&&temp.syntheticValueSnapshot&&temp.names.length===1&&temp.values.length===1&&
        temp.values[0]?.kind==="identifier"&&!temp.definition&&!temp.debugDeclaration&&
        first?.kind==="assign"&&first.targets.length===1&&first.values.length===1&&
        first.targets[0]?.kind==="identifier"&&first.values[0]?.kind==="identifier"&&
        second?.kind==="assign"&&second.targets.length===1&&second.values.length===1&&
        second.targets[0]?.kind==="identifier"&&second.values[0]?.kind==="identifier"){
        const snapshot=declarations.get(temp),x=owners.get(first.targets[0]),y=owners.get(second.targets[0]);
        if(snapshot&&x&&y&&x!==y&&x!==snapshot&&y!==snapshot&&
          owners.get(temp.values[0])===x&&owners.get(first.values[0])===y&&
          owners.get(second.values[0])===snapshot&&
          !snapshot.captured&&!snapshot.writes.length&&snapshot.reads.length===1&&
          snapshot.reads[0]!.node===second.values[0]){
          // Native Luau writes the right-hand slot first to avoid clobbering
          // the saved value. Publish both RHS values before either write.
          statements.push({kind:"assign",targets:[second.targets[0],first.targets[0]],
            values:[temp.values[0],first.values[0]]});
          i+=2;
          continue;
        }
      }
      statements.push(temp);
    }
    return statements.length===b.statements.length?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
