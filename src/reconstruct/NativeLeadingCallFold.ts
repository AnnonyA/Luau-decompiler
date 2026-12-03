import {analyzeBindings} from "../analysis/Bindings.js";
import type {CallExpression,Chunk,Expression} from "../ast/Ast.js";
import {rewriteBlocks,rewriteExpression} from "../ast/AstWalk.js";
import {isFastCall,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

const literalLoads=new Set([Opcode.LOADN,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX]);
function firstCall(expr:Expression,depth=0):CallExpression|undefined {
  if(depth>=20)return;
  switch(expr.kind){
    case "call":return expr.callee.kind==="identifier"?expr:firstCall(expr.callee,depth+1);
    case "method-call":case "property":return firstCall(expr.object,depth+1);
    case "paren":return firstCall(expr.expression,depth+1);
    case "index":return firstCall(expr.table,depth+1);
  }
}

/** Recover an ordinary imported callee which was lifted above a literal
 * array by name/slot recovery. The original ordered bytecode, not apparent
 * source purity, proves the exact boundary to restore. */
export function recoverNativeLeadingCallFold(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body), owners=new Map<object,(typeof bindings)[number]>();
  const lexical=new Set(bindings.flatMap(b=>b.reads.map(r=>r.node as object)));
  for(const b of bindings)if(b.declaration.kind==="local"&&b.declaration.names.length===1)owners.set(b.declaration,b);
  const body=rewriteBlocks(ast.body,b=>{
    const list=b.statements.slice();let changed=false;
    for(let i=0;i+2<list.length;i++){
      const before=list[i]!,literal=list[i+1]!,after=list[i+2]!;
      if(before.kind!=="local"||before.names.length!==1||before.values.length!==1||before.debugDeclaration||
        before.types?.some(Boolean)||before.slotDefinitions||!before.definition||before.definition.debugName||
        before.values[0]?.kind!=="identifier"||lexical.has(before.values[0])||
        literal.kind!=="local"||literal.names.length!==1||literal.values.length!==1||
        literal.names[0]===before.values[0].name||
        literal.values[0]?.kind!=="table"||!literal.values[0].nativeTableSite||after.kind!=="expression-stmt")continue;
      const source=before.values[0],value=literal.values[0],table=value.nativeTableSite!;
      if(value.fields.length<1||value.fields.length>32||value.fields.some(f=>f.key||f.name||f.value.kind!=="literal"))continue;
      const call=firstCall(after.expression),site=call?.evaluation,def=before.definition,owner=owners.get(before);
      if(!owner||owner.captured||owner.writes.length||owner.reads.length!==1||call?.callee.kind!=="identifier"||
        owner.reads[0]?.node!==call.callee||site?.ownerProtoId!==def.prototypeId||site.operandPcs[0]===undefined||
        table.ownerProtoId!==def.prototypeId)continue;
      const p=raw.prototypes[def.prototypeId],np=module.prototypes[def.prototypeId];
      if(!p||!np)continue;
      const rawPC=(pc:number)=>{const n=np.instructions.find(x=>x.pc===pc);return n?.originalPc??n?.pc;};
      if(rawPC(site.operandPcs[0]!)!==def.pc)continue;
      const alloc=p.instructions.findIndex(x=>x.pc===table.pc), lookup=p.instructions.findIndex(x=>x.pc===def.pc),
        invoke=p.instructions.findIndex(x=>x.pc===rawPC(site.pc));
      if(alloc<0||alloc>=lookup||lookup>=invoke||invoke-alloc>100)continue;
      const a=p.instructions[alloc]!, get=p.instructions[lookup]!, c=p.instructions[invoke]!, store=p.instructions[lookup-1]!;
      const k=get.constantIndex===undefined?undefined:p.constants[get.constantIndex],line=lineAt(p,get.pc);
      const global=get.opcode===Opcode.GETGLOBAL&&k?.kind==="string"&&k.value===source.name;
      const imported=get.opcode===Opcode.GETIMPORT&&k?.kind==="import"&&k.path.length===1&&k.path[0]===source.name;
      if(a.opcode!==Opcode.NEWTABLE||a.a!==table.register||store.opcode!==Opcode.SETLIST||store.a!==table.register||
        store.c!==value.fields.length+1||store.aux!==1||store.b!==table.register+1||
        lookup-alloc!==value.fields.length+2||
        p.instructions.slice(alloc+1,lookup-1).some((x,j)=>!literalLoads.has(x.opcode)||x.jumpTarget!==undefined||x.a!==table.register+1+j)||
        !global&&!imported||
        get.a!==def.register||c.a!==def.register||c.opcode!==Opcode.CALL&&c.opcode!==Opcode.CALLFB||
        line===undefined||line!==lineAt(p,c.pc)||
        p.locals.some(l=>l.register===def.register&&l.startPc<=c.pc&&l.endPc>get.pc)||
        p.instructions.some(x=>x.jumpTarget!==undefined&&x.jumpTarget> a.pc&&x.jumpTarget<=c.pc)||
        p.instructions.slice(lookup+1,invoke).some(x=>x.defs.includes(def.register)||x.uses.includes(def.register)||
          x.jumpTarget!==undefined||x.opcode===Opcode.RETURN||isFastCall(x.opcode)))continue;
      list.splice(i,3,literal,{...after,expression:rewriteExpression(after.expression,e=>
        e===call.callee?{kind:"paren",expression:source}:e)});
      changed=true;
    }
    return changed?{...b,statements:list}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
