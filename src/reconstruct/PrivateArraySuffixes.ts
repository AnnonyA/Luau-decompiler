import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** An allocation followed by a native fixed initial list packet is a
 * constructor. Fold its delayed slots only when the table cannot be
 * observed, aliased or used by any of the element evaluations. */
export function recoverPrivateArraySuffixes(ast:Chunk,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const locals=new Map<object,LexicalBinding>();
  for(const b of bindings)if(b.declaration.kind==="local"&&b.declaration.names.length===1)locals.set(b.declaration,b);
  const result=rewriteBlocks(ast.body,scope=>{
    const statements:Statement[]=[];
    for(let s=0;s<scope.statements.length;s++){
      const local=scope.statements[s]!,store=scope.statements[s+1];
      const cell=locals.get(local);
      if(cell&&!cell.captured&&!cell.writes.length&&local.kind==="local"&&local.values.length===1&&
        store?.kind==="assign"&&store.targets.length===store.values.length&&store.values.length>=2&&store.values.length<=16){
        const list=local.values[0],site=list?.kind==="table"&&list.nativeTableSite;
        if(list?.kind==="table"&&list.fields.length===0&&site&&
          cell.reads.filter(r=>r.statement===store).length===store.targets.length&&
          store.targets.every((target,n)=>target.kind==="index"&&target.table.kind==="identifier"&&
            cell.reads.some(r=>r.statement===store&&r.node===target.table)&&
            target.key.kind==="literal"&&target.key.value===n+1)){
          const p=raw.prototypes[site.ownerProtoId];
          const at=p?.instructions.findIndex(i=>i.pc===site.pc)??-1;
          const init=at>=0?p?.instructions[at]:undefined;
          const length=store.values.length;
          if(p&&init?.opcode===Opcode.NEWTABLE&&init.a===site.register&&init.b===0&&init.aux===length){
            let finish=at+1;
            for(;finish<p.instructions.length&&finish-at<=100;finish++){
              const i=p.instructions[finish]!;
              if(i.opcode===Opcode.SETLIST&&i.a===site.register&&i.aux===1&&
                i.b>site.register&&i.c===length+1)break;
              if(i.opcode===Opcode.RETURN||i.defs.includes(site.register)||i.uses.includes(site.register)||
                i.capture?.type!==CaptureType.UPVAL&&i.capture?.source===site.register){finish=Infinity;break;}
            }
            const packet=p.instructions[finish];
            if(packet?.opcode===Opcode.SETLIST&&packet.a===site.register&&packet.aux===1&&packet.c===length+1&&
              p.instructions.slice(at+1,finish).every(i=>i.jumpTarget===undefined||
                i.jumpTarget>init.pc&&i.jumpTarget<=packet.pc)){
              const one=(v:Expression):Expression=>v.kind==="call"||v.kind==="method-call"||v.kind==="vararg"?
                {kind:"paren",expression:v}:v;
              const fields=store.values.map((v,index)=>({list:true,value:index===length-1?one(v):v}));
              statements.push({...local,values:[{...list,fields}]});s++;continue;
            }
          }
        }
      }
      statements.push(local);
    }
    return statements.length===scope.statements.length?scope:{...scope,statements};
  });
  return result===ast.body?ast:{...ast,body:result};
}
