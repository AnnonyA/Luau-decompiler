import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { CallExpression, Chunk, Expression, Statement } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";
import { isValidIdentifier } from "./Naming.js";

function lexical(bindings: LexicalBinding[]) {
  const out=new Map<object,LexicalBinding>();
  for(const b of bindings)for(const r of [...b.reads,...b.writes]){
    const node=r.declarationRoot?r.statement:r.node, previous=out.get(node);
    if(previous&&previous!==b)return undefined;
    out.set(node,b);
  }
  return out;
}
function fieldStore(s:Statement|undefined){
  if(s?.kind!=="assign"||s.targets.length!==1||s.values.length!==1)return;
  const x=s.targets[0]!;
  if(x.kind==="index"&&x.key.kind==="literal"&&typeof x.key.value==="string")
    return {receiver:x.table,name:x.key.value,value:s.values[0]!};
  if(x.kind==="property")return {receiver:x.object,name:x.name,value:s.values[0]!};
}

/** A native reserved two-field record may print as a private local closure
 * followed by two separate stores. Rejoin the exact O0 allocation, named
 * uncaptured closure and dynamic field read. Preserve ordinary CALL
 * activations when the reconstructed field becomes visible to the compiler. */
export function recoverNativeO0MixedRecords(ast:Chunk, normalized:BytecodeModule, raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.DUPTABLE)&&p.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE)))return ast;
  const maps=new Map<number,{raw:Map<number,number>;normalized:Map<number,number>;targets:Set<number>}>();
  function one():boolean {
    const {bindings}=analyzeBindings(ast.body), names=lexical(bindings);
    if(!names)return false;
    let parents:Map<object,object|null>|undefined, exhausted=false;
    function guardedUses(owner:LexicalBinding, removed:ReadonlySet<object>):CallExpression[]|undefined{
      if(exhausted)return;
      if(!parents){
        parents=new Map();
        const todo:Array<[object,object]>=[[ast.body,ast]];
        let budget=100000;
        while(todo.length){
          if(--budget<0){exhausted=true;return;}
          const [object,parent]=todo.pop()!;
          if(parents.has(object)){parents.set(object,null);continue;}
          parents.set(object,parent);
          for(const child of Object.values(object))if(child&&typeof child==="object")todo.push([child,object]);
        }
      }
      const calls:CallExpression[]=[];
      for(const use of owner.reads){
        if(removed.has(use.node))continue;
        let operand=parents.get(use.node) as Expression|null|undefined;
        if(operand?.kind!=="property"||operand.object!==use.node)return;
        let consumer=parents.get(operand) as Expression|null|undefined;
        while(consumer?.kind==="paren"&&consumer.expression===operand){
          operand=consumer;consumer=parents.get(operand) as Expression|null|undefined;
        }
        if(consumer?.kind!=="call"||consumer.callee!==operand||consumer.inlineForIdentity)return;
        calls.push(consumer);
      }
      return calls;
    }
    for(const owner of bindings){
      const d=owner.declaration, ss=owner.scope.statements;
      if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||owner.captured||owner.writes.length)continue;
      const table=d.values[0], site=table?.kind==="table"?table.nativeTableSite:undefined;
      if(table?.kind!=="table"||table.fields.length||!site)continue;
      const at=ss.indexOf(d), fn=ss[at-1], one=fieldStore(ss[at+1]), two=fieldStore(ss[at+2]);
      if(at<1||fn?.kind!=="function-decl"||!fn.local||fn.closureIdentity||!fn.creationSite||
        fn.creationSite.ownerProtoId!==site.ownerProtoId||!one||!two||one.name===two.name||
        !isValidIdentifier(one.name)||!isValidIdentifier(two.name)||names.get(one.receiver)!==owner||names.get(two.receiver)!==owner||
        one.value.kind!=="identifier"||two.value.kind!=="property"||two.value.object.kind!=="identifier"||
        names.has(two.value.object))continue;
      const local=names.get(one.value);
      if(!local||local.declaration!==fn||local.captured||local.writes.length||local.reads.length!==1)continue;
      const id=site.ownerProtoId,p=raw.prototypes[id],n=normalized.prototypes[id];
      if(!p||!n||p.maxStackSize>205)continue;
      let ix=maps.get(id);
      if(!ix){
        ix={raw:new Map(p.instructions.map((op,i)=>[op.pc,i])),
          normalized:new Map(n.instructions.map(op=>[op.pc,op.originalPc??op.pc])),
          targets:new Set(p.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]))};
        maps.set(id,ix);
      }
      const where=ix.raw.get(site.pc);
      if(where===undefined)continue;
      const [reserve,key1,create,write1,key2,get,read,write2]=p.instructions.slice(where,where+8);
      if(reserve?.opcode!==Opcode.DUPTABLE||reserve.a!==site.register||
        key1?.opcode!==Opcode.LOADK||key2?.opcode!==Opcode.LOADK||
        create?.opcode!==Opcode.NEWCLOSURE||ix.normalized.get(fn.creationSite.pc)!==create.pc||
        write1?.opcode!==Opcode.SETTABLE||write1.a!==create.a||write1.b!==reserve.a||write1.c!==key1.a||
        get?.opcode!==Opcode.GETGLOBAL||read?.opcode!==Opcode.GETTABLEKS||read.b!==get.a||
        write2?.opcode!==Opcode.SETTABLE||write2.a!==read.a||write2.b!==reserve.a||write2.c!==key2.a)continue;
      const template=p.constants[reserve.d],first=p.constants[key1.d],last=p.constants[key2.d];
      const global=p.constants[get.constantIndex??-1], property=p.constants[read.constantIndex??-1];
      const child=raw.prototypes[p.childProtoIds[create.d]??-1],line=lineAt(p,reserve.pc);
      if(template?.kind!=="table"||template.keys.length!==2||template.keys[0]!==key1.d||template.keys[1]!==key2.d||
        first?.kind!=="string"||first.value!==one.name||last?.kind!=="string"||last.value!==two.name||
        global?.kind!=="string"||global.value!==two.value.object.name||property?.kind!=="string"||property.value!==two.value.name||
        !child||child.numUpvalues||child.debugName!==one.name||child.numParams!==fn.params.length||child.isVararg!==fn.isVararg||
        line===undefined||[key1,create,write1,key2,get,read,write2].some(op=>ix!.targets.has(op.pc)||lineAt(p,op.pc)!==line)||
        p.locals.some(l=>l.register===create.a&&l.startPc<=write1.pc&&l.endPc>create.pc))continue;
      const removed=new Set<object>([one.receiver,two.receiver,one.value]);
      const calls=guardedUses(owner,removed);
      if(!calls)continue;
      const {kind:_,name:__,local:___,...contents}=fn;
      const closure:Expression={...contents,kind:"function-expr",debugName:one.name};
      const before=ss.slice(at-1,at+3);
      d.values[0]={...table,fields:[{name:one.name,value:closure},{name:two.name,value:two.value}]};
      ss.splice(at-1,4,d);
      const after=lexical(analyzeBindings(ast.body).bindings);
      const valid=!!after&&[...names].every(([node,b])=>{
        if(removed.has(node))return !after.has(node);
        const a=after.get(node);
        return a?.name===b.name&&a.declarationIndex===b.declarationIndex&&a.declaration===(b.declaration===fn?closure:b.declaration);
      })&&[...after.keys()].every(node=>names.has(node));
      if(valid){
        for(const c of calls)c.preserveBoundary=true;
        return true;
      }
      ss.splice(at-1,1,...before);
      d.values[0]=table;
    }
    return false;
  }
  for(let count=0;count<18&&one();count++){ /* next native record */ }
  return ast;
}
