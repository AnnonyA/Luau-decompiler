import {analyzeBindings} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {forEachChildExpression,rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

const safeOperands=new Set([Opcode.MOVE,Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.LOADN,
  Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL,Opcode.LOADB]);
const call=(op:Opcode)=>op===Opcode.CALL||op===Opcode.CALLFB;
const closure=(op:Opcode)=>op===Opcode.NEWCLOSURE||op===Opcode.DUPCLOSURE;
type Origin={ownerProtoId:number;pc:number};
const closureAt=(s:Statement|undefined):{origin:Origin;name:string}|undefined=>{
  if(s?.kind==="local"&&s.names.length===1&&s.values.length===1){
    const f=s.values[0]!;
    if(f.kind==="function-expr"&&f.creationSite)return {origin:f.creationSite,name:s.names[0]!};
  }
  if(s?.kind==="function-decl"&&s.local&&s.creationSite)return {origin:s.creationSite,name:s.name};
};

/** A pending private table should stay at its original allocation. Only
 * move it over sibling statements if their native operations use different
 * slots and none can observe the table or change its lexical visibility. */
export function recoverAllocationOrder(ast:Chunk,mod:BytecodeModule):Chunk{
  const cache=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const norm=mod.prototypes[id]!,raw=normalizationSource(norm), ops=raw.instructions;
    const indices=new Map(ops.map((op,i)=>[op.pc,i]));
    const normToRaw=new Map(norm.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const targets=new Set(ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
    return {ops,raw,targets,index:(pc:number)=>indices.get(normToRaw.get(pc)??-1)};
  }
  function at(id:number){
    if(!mod.prototypes[id])return;
    if(!cache.has(id))cache.set(id,evidence(id));
    return cache.get(id);
  }
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const rows=[...b.statements];
    for(let i=1;i<rows.length;i++){
      const s=rows[i]!;
      if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||s.types?.some(Boolean))continue;
      const val=s.values[0]!,name=s.names[0]!;
      if(val.kind!=="table"||val.fields.length||val.templateKeys||!val.allocationSite)continue;
      const site=val.allocationSite, ev=at(site.ownerProtoId), a=ev?.index(site.pc);
      if(!ev||a===undefined||ev.raw.maxStackSize>176)continue;
      const {ops,targets,raw,index}=ev,alloc=ops[a]!;
      if(alloc.opcode!==Opcode.NEWTABLE||alloc.a!==site.register||targets.has(alloc.pc))continue;
      const agrees=(j:number)=>!targets.has(ops[j]!.pc)&&ops[j]!.jumpTarget===undefined;
      const before=rows[i-1]!;
      // Lone statement call: every CALL in the raw prefix must be the exact
      // rendered call or a nested callee or argument at its identical site.
      if(before.kind==="expression-stmt"&&before.expression.kind==="call"&&
         before.expression.evaluation?.ownerProtoId===site.ownerProtoId){
        const end=index(before.expression.evaluation.pc);
        if(end!==undefined&&end>a&&end-a<=60&&!analyzeBindings(block([before])).globals.has(name)){
          const todo:Expression[]=[before.expression], candidates=new Set<number>();
          let valid=true, fuel=200;
          while(todo.length&&--fuel>0){
            const e=todo.pop()!;
            if(e.kind==="call"){
              const x=e.evaluation?.ownerProtoId===site.ownerProtoId?index(e.evaluation.pc):undefined;
              if(x===undefined||x<=a||x>end||!call(ops[x]!.opcode)||candidates.has(x)){valid=false;break;}
              candidates.add(x);
            }else if(!["identifier","literal","paren"].includes(e.kind)){valid=false;break;}
            forEachChildExpression(e,v=>todo.push(v));
          }
          if(valid&&fuel>0)for(let j=a+1;j<=end;j++){
            const op=ops[j]!;
            if(!agrees(j)||op.uses.includes(alloc.a)||op.defs.includes(alloc.a)||
               (call(op.opcode)?!candidates.has(j)||op.a<=alloc.a:!safeOperands.has(op.opcode))){
              valid=false;break;
            }
          }
          if(valid&&fuel>0){rows[i-1]=s;rows[i]=before;changed=true;continue;}
        }
      }
      // A private module's first anonymous field was assigned natively
      // before subsequent closure literals. Restore that contiguous packet
      // only if all crossed captures and resolved names remain unchanged.
      const wr=rows[i+1];
      if(raw.locals.length||wr?.kind!=="assign"||wr.targets.length!==1||wr.values.length!==1)continue;
      const target=wr.targets[0]!, f=wr.values[0]!;
      if(target.kind!=="property"||target.object.kind!=="identifier"||target.object.name!==name||
         f.kind!=="function-expr"||f.creationSite?.ownerProtoId!==site.ownerProtoId||
         index(f.creationSite.pc)!==a+1)continue;
      const first=ops[a+1]!;
      if(!closure(first.opcode)||!agrees(a+1)||first.a===alloc.a)continue;
      if(first.opcode===Opcode.DUPCLOSURE){
        const c=raw.constants[first.d];
        if(!f.closureIdentity||f.closureIdentity.inlineCaptureInitializer||
           f.closureIdentity.constantIndex!==first.d||c?.kind!=="closure"||
           raw.constants.filter(k=>k.kind==="closure"&&k.protoId===c.protoId).length!==1||
           ops.filter(op=>op.opcode===Opcode.DUPCLOSURE&&op.d===first.d).length!==1)continue;
      }else if(f.closureIdentity)continue;
      const skipCaptures=(j:number)=>{
        const stop=j+200;
        while(j<stop&&ops[j]?.opcode===Opcode.CAPTURE){
          if(!agrees(j)||ops[j]!.uses.includes(alloc.a))return;
          j++;
        }
        return j<stop?j:undefined;
      };
      const storeAt=skipCaptures(a+2);
      const store=storeAt===undefined?undefined:ops[storeAt],key=store&&raw.constants[store.constantIndex??-1];
      if(!store||storeAt===undefined||!agrees(storeAt)||store.opcode!==Opcode.SETTABLEKS||
         store.b!==alloc.a||store.a!==first.a||key?.kind!=="string"||key.value!==target.name)continue;
      let cursor=storeAt+1;
      const reads=analyzeBindings(block([{kind:"expression-stmt",expression:f}])).globals;
      for(let j=Math.max(0,i-20);j<i;j++){
        const start=j;
        let valid=true; cursor=storeAt+1;
        for(let k=j;k<i;k++){
          const stmt=rows[k]!;
          let binding=closureAt(stmt), length=1, effect=stmt;
          if(!binding&&stmt.kind==="local"&&stmt.names.length===1&&!stmt.values.length){
            const following=rows[k+1];
            if(following?.kind==="assign"&&following.targets.length===1&&following.targets[0]?.kind==="identifier"&&
               following.targets[0].name===stmt.names[0]&&following.values.length===1&&following.values[0]?.kind==="function-expr"&&
               following.values[0].creationSite){
              binding={origin:following.values[0].creationSite,name:stmt.names[0]!};
              effect=following;length=2;k++;
            }
          }
          const point=binding?.origin.ownerProtoId===site.ownerProtoId?index(binding.origin.pc):undefined;
          const op=point===undefined?undefined:ops[point];
          if(!binding||point===undefined||!op||!closure(op.opcode)||!agrees(point)||op.a===alloc.a||
             point<cursor||point>cursor+1||length===2&&point!==cursor+1||
             point===cursor+1&&(!agrees(cursor)||ops[cursor]!.opcode!==Opcode.LOADNIL||ops[cursor]!.a!==op.a)||
             reads.has(binding.name)||binding.name===name||analyzeBindings(block([effect])).globals.has(name)){
            valid=false;break;
          }
          const end=skipCaptures(point+1);
          if(end===undefined){valid=false;break;}
          cursor=end;
        }
        if(valid){
          rows.splice(start,i+2-start,s,wr,...rows.slice(start,i));i++;changed=true;break;
        }
      }
    }
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
