import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Statement,TableField} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** A scalar boolean branch can make the reconstructor flush a table too
 * soon. Restore its last field only when the native ordered template and
 * its actual stores prove one private constructor with no observable access. */
export function recoverPrivateTemplateTails(ast:Chunk,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const declarationOwners=new Map<object,LexicalBinding>();
  const referenceOwners=new Map<object,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)declarationOwners.set(b.declaration,b);
    for(const {node} of b.reads){
      const prior=referenceOwners.get(node);
      referenceOwners.set(node,prior===undefined||prior===b?b:null);
    }
  }
  const body=rewriteBlocks(ast.body,b=>{
    const statements:Statement[]=[];
    for(let n=0;n<b.statements.length;n++){
      const local=b.statements[n]!,write=b.statements[n+1];
      const owner=declarationOwners.get(local);
      let folded:typeof local|undefined;
      if(local.kind==="local"&&local.values.length===1&&owner&&!owner.captured&&!owner.writes.length&&
        write?.kind==="assign"&&write.targets.length===1&&write.values.length===1){
        const table=local.values[0],lhs=write.targets[0],rhs=write.values[0];
        if(table?.kind==="table"&&table.nativeTableSite&&lhs?.kind==="property"&&lhs.object.kind==="identifier"&&
          referenceOwners.get(lhs.object)===owner&&rhs?.kind==="binary"&&(rhs.op==="~="||rhs.op==="==")&&
          rhs.left.kind==="identifier"&&rhs.right.kind==="literal"&&rhs.right.value===null){
          const compared=referenceOwners.get(rhs.left), site=table.nativeTableSite,p=raw.prototypes[site.ownerProtoId];
          const index=p?.instructions.findIndex(i=>i.pc===site.pc)??-1;
          const allocation=index>=0?p?.instructions[index]:undefined;
          const template=allocation?.opcode===Opcode.DUPTABLE?p?.constants[allocation.d]:undefined;
          const fields=new Map(table.fields.map(field=>[field.name,field]));
          const placeholder=fields.get(lhs.name);
          if(compared&&compared!==owner&&p&&allocation?.a===site.register&&template?.kind==="tableWithConstants"&&
            template.entries.length===fields.size&&fields.size===table.fields.length&&fields.size<=16&&
            placeholder?.value.kind==="literal"&&placeholder.value.value===null){
            const ordered:TableField[]=[];
            const keys: number[]=[];
            let exact=true;
            for(const entry of template.entries){
              const key=p.constants[entry.key];
              const field=key?.kind==="string"?fields.get(key.value):undefined;
              if(!field||field.list||field.key||!field.name||!isValidIdentifier(field.name)){exact=false;break;}
              const constant=entry.value>=0?p.constants[entry.value]:undefined;
              if(constant){
                if(field.value.kind!=="literal"||!("value" in constant)||!Object.is(field.value.value,constant.value)){
                  exact=false;break;
                }
              }else{
                keys.push(entry.key);
                if(field!==placeholder&&(field.value.kind!=="literal"&&field.value.kind!=="identifier")){exact=false;break;}
              }
              ordered.push(field);
            }
            if(exact&&ordered.at(-1)===placeholder&&keys.length>1){
              let at=index+1,comparedRegister:number|undefined;
              for(const key of keys.slice(0,-1)){
                const store=p.instructions[at++];
                const constant=p.constants[key];
                const field=constant?.kind==="string"?fields.get(constant.value):undefined;
                if(store?.opcode!==Opcode.SETTABLEKS||store.b!==site.register||store.constantIndex!==key||
                  store.a===site.register||!field){exact=false;break;}
                if(field.value.kind==="identifier"&&referenceOwners.get(field.value)===compared)
                  comparedRegister=store.a;
              }
              const [jump,zero,one,store]=p.instructions.slice(at,at+4);
              if(exact&&comparedRegister!==undefined&&jump?.opcode===Opcode.JUMPXEQKNIL&&jump.a===comparedRegister&&
                jump.jumpTarget===one?.pc&&zero?.opcode===Opcode.LOADB&&one?.opcode===Opcode.LOADB&&
                zero.a===one.a&&zero.a!==site.register&&zero.a!==comparedRegister&&zero.b===0&&one.b===1&&
                zero.jumpTarget===store?.pc&&store?.opcode===Opcode.SETTABLEKS&&store.a===zero.a&&store.b===site.register&&
                store.constantIndex===keys.at(-1)&&(((jump.aux??0)>>>31)!==0)===(rhs.op==="~=")){
                const restored=ordered.map(field=>field===placeholder?{...field,value:rhs}:field);
                folded={...local,values:[{...table,fields:restored}]};
                n++;
              }
            }
          }
        }
      }
      statements.push(folded??local);
    }
    return statements.length===b.statements.length?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
