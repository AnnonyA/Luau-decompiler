import type {Chunk} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {nativeTypes} from "../decode/TypeSignatures.js";

/** A wire register type applies only to its exact original debug lifetime.
 * Reused compiler temps, opened and imported registers and untracked
 * identifiers do not get source type annotations by register number alone. */
export function applyNativeLocalTypes(ast:Chunk,mod:BytecodeModule):Chunk{
  const cache=new Map<number,ReturnType<typeof load>>();
  function load(id:number){
    const proto=mod.prototypes[id];if(!proto)return;
    const raw=normalizationSource(proto);
    if(!raw.locals.length||!raw.typeInfo?.length)return;
    const typed=nativeTypes(raw,mod.typesVersion)?.locals;
    if(!typed?.length)return;
    const bySlot=new Map<number,typeof raw.locals>();
    for(const x of raw.locals){
      const rows=bySlot.get(x.register)??[];rows.push(x);bySlot.set(x.register,rows);
    }
    const typeByStart=new Map<string,{name:string;type:string}|null>();
    for(const entry of typed){
      const records=bySlot.get(entry.register)??[];
      // The compiler starts the type region at the initializer, while
      // lexical debug visibility starts after that initializer finishes.
      const anchors=records.filter(x=>x.endPc===entry.endPc&&x.startPc>=entry.startPc);
      const local=anchors[0];
      if(anchors.length!==1||!local||records.some(x=>x!==local&&x.startPc<local.startPc&&x.endPc>entry.startPc))continue;
      const value={name:local.name,type:entry.type},k=entry.register+":"+local.startPc;
      typeByStart.set(k,typeByStart.has(k)?null:value);
    }
    return {typeByStart,byPc:new Map(raw.instructions.map(op=>[op.pc,op])),
      mapped:new Map(proto.instructions.map(op=>[op.pc,op.originalPc??op.pc]))};
  }
  const b=rewriteBlocks(ast.body,block=>{
    let changed=false;
    const statements=block.statements.map(s=>{
      if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||!s.definition?.debugName)return s;
      const {prototypeId:id,pc,register,debugName}=s.definition;
      if(!cache.has(id))cache.set(id,load(id));
      const found=cache.get(id);if(!found)return s;
      const op=found.byPc.get(found.mapped.get(pc)??pc);
      if(!op||!op.defs.includes(register))return s;
      const type=found.typeByStart.get(register+":"+(op.pc+op.width));
      if(type?.name!==debugName)return s;
      // Existing analysis may carry a more useful source type. Wire
      // TABLE/FUNCTION tags have no member/signature information.
      if(!type||s.types?.[0]||type.type.includes("any"))return s;
      changed=true;return {...s,types:[type.type]};
    });
    return changed?{...block,statements}:block;
  });
  return b===ast.body?ast:{...ast,body:b};
}
