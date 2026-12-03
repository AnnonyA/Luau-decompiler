import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Expression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt, type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Luau O0 can encode a named constructor field as a constant-key SETTABLE.
 * Recognize one contiguous sequence of those ordinary fixed-result call
 * packets. The native table can't leak into any of the global lookups/calls.
 * Keep the original allocation and store order, including non-initial stores. */
export function recoverO0PrivateRecords(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  const input=ast.body.statements;
  const proto=raw.prototypes[raw.mainProtoId];
  if(!proto?.lineInfo||!proto.instructions.some(i=>i.opcode===Opcode.SETTABLE))return ast;
  const top=proto;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map(bindings.filter(b=>b.declaration.kind==="local"&&b.declaration.names.length===1).map(b=>[b.declaration,b]));
  const localReads=new Map<object,(typeof bindings)[number]|null>();
  for(const binding of bindings)for(const {node} of binding.reads){
    const prior=localReads.get(node);
    localReads.set(node,prior===undefined||prior===binding?binding:null);
  }
  const locations=new Map(top.instructions.map((i,n)=>[i.pc,n]));
  const rawPcBySite=new Map(normalized.prototypes[top.id]?.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const nameOf=(f:TableField):string|undefined=>f.list?undefined:
    f.name??(f.key?.kind==="literal"&&typeof f.key.value==="string"?f.key.value:undefined);
  const stringAt=(i:typeof top.instructions[number]|undefined)=>{
    const c=i?.constantIndex===undefined?undefined:top.constants[i.constantIndex];
    return c?.kind==="string"?c.value:undefined;
  };
  const unparen=(expr:Expression)=>{while(expr.kind==="paren")expr=expr.expression;return expr;};
  const matchesAllocation=(fields:readonly TableField[], ins:typeof top.instructions[number]):boolean=>{
    if(ins.opcode===Opcode.NEWTABLE)
      return ins.aux===0&&ins.b>=1&&ins.b===Math.ceil(Math.log2(fields.length))+1;
    if(ins.opcode!==Opcode.DUPTABLE)return false;
    const template=top.constants[ins.d];
    return template?.kind==="table"&&template.keys.length===fields.length&&template.keys.every((key,index)=>{
      const c=top.constants[key];
      return c?.kind==="string"&&c.value===nameOf(fields[index]!);
    });
  };
  // Match the already presented prefix against the actual literal packet.
  // No lookups or calls are allowed in this part, and every nested table
  // gets its own storage and exactly the native ordered keys.
  function literalAt(v:Expression,pcIndex:number,reg:number,line:number,depth:number):number|undefined {
    if(depth>4)return;
    const i=top.instructions[pcIndex];
    if(!i||i.a!==reg||lineAt(top,i.pc)!==line)return;
    if(v.kind==="literal"){
      if(i.opcode===Opcode.LOADNIL&&v.value===null||
         i.opcode===Opcode.LOADB&&i.c===0&&v.value===(i.b!==0)||
         i.opcode===Opcode.LOADN&&Object.is(v.value,i.d))return pcIndex+1;
      if(i.opcode!==Opcode.LOADK)return;
      const c=i.constantIndex===undefined?undefined:top.constants[i.constantIndex];
      if(c&&"value" in c&&Object.is(c.value,v.value))return pcIndex+1;
      return;
    }
    if(v.kind!=="table"||v.fields.length>32)return;
    if(!v.fields.length)return i.opcode===Opcode.NEWTABLE&&i.aux===0&&i.b===0?pcIndex+1:undefined;
    if(!matchesAllocation(v.fields,i))return;
    return prefixAt(v.fields,pcIndex+1,reg,line,depth+1);
  }
  function prefixAt(fields:readonly TableField[],start:number,reg:number,line:number|undefined,depth=0):number|undefined {
    let cursor=start;
    const seen=new Set<string>();
    for(const f of fields){
      const k=top.instructions[cursor],load=top.instructions[cursor+1];
      const name=nameOf(f);
      if(!name||seen.has(name)||k?.opcode!==Opcode.LOADK||!load||
        k.a<=reg||load.a<=k.a||stringAt(k)!==name)return;
      const lineOfKey=lineAt(top,k.pc);
      if(lineOfKey===undefined||line!==undefined&&lineOfKey!==line)return;
      const next=literalAt(f.value,cursor+1,load.a,lineOfKey,depth);
      const store=next===undefined?undefined:top.instructions[next];
      if(next===undefined||store?.opcode!==Opcode.SETTABLE||store.b!==reg||store.c!==k.a||
        store.a!==load.a||lineAt(top,store.pc)!==lineOfKey)return;
      cursor=next+1;
      seen.add(name);
    }
    return cursor;
  }
  function localField(v:Expression,idx:number,keyReg:number,tableReg:number,line:number):number|undefined {
    const ins=top.instructions[idx];
    if(!ins||ins.a<=keyReg||lineAt(top,ins.pc)!==line)return;
    if(v.kind!=="property")return literalAt(v,idx,ins.a,line,0);
    if(ins.opcode!==Opcode.GETTABLEKS||v.name!==stringAt(ins)||v.object.kind!=="identifier"||
      ins.b>=tableReg)return;
    const owner=localReads.get(v.object),decl=owner?.declaration;
    if(!owner||owner.captured||owner.writes.length||decl?.kind!=="local"||
      decl.names.length!==1||decl.definition?.prototypeId!==top.id||decl.definition.register!==ins.b)return;
    const from=locations.get(decl.definition.pc);
    if(from===undefined||from>=idx||!top.instructions[from]?.defs.includes(ins.b)||
      top.instructions.slice(from+1,idx).some(i=>i.defs.includes(ins.b)))return;
    return idx+1;
  }
  for(let offset=0;offset<input.length;offset++){
    const stmt=input[offset];
    if(stmt?.kind!=="local"||stmt.names.length!==1||stmt.values.length!==1||stmt.debugDeclaration)continue;
    const table=stmt.values[0],site=table?.kind==="table"?table.nativeTableSite:undefined;
    if(!table||table.kind!=="table"||table.fields.length>16||!site||site.ownerProtoId!==top.id)continue;
    const start=locations.get(site.pc);
    const init=start===undefined?undefined:top.instructions[start];
    const initLine=init&&lineAt(top,init.pc);
    if(start===undefined||initLine===undefined||!init||init.a!==site.register)continue;
    const template=init.opcode===Opcode.DUPTABLE?top.constants[init.d]:undefined;
    const initNew=init.opcode===Opcode.NEWTABLE&&init.aux===0&&init.b>=2&&init.b<=8;
    if(!initNew&&template?.kind!=="table")continue;
    const cell=owners.get(stmt);
    if(!cell||cell.captured||cell.writes.length)continue;
    let alias:typeof stmt|undefined;
    const fields:TableField[]=[...table.fields], keys=new Set(fields.map(nameOf));
    const prefix=prefixAt(fields,start+1,site.register,undefined);
    if(prefix===undefined||(fields.length>0&&(lineAt(top,top.instructions[start+1]!.pc)??initLine)<=initLine))continue;
    let cursor=prefix;
    for(let index=0;index<128;index++){
      const store=input[offset+1+index];
      if(store?.kind!=="assign"||store.targets.length!==1||store.values.length!==1)break;
      const target=store.targets[0]!;
      if(target.kind!=="index"||target.table.kind!=="identifier"||target.key.kind!=="literal"||
        typeof target.key.value!=="string"||!isValidIdentifier(target.key.value))break;
      const key=target.key.value;
      const refs=cell.reads.filter(r=>r.statement===store);
      if(keys.has(key)||refs.length!==1||refs[0]!.node!==target.table)break;
      const [field,callee,base]=top.instructions.slice(cursor,cursor+3);
      if(field?.opcode!==Opcode.LOADK||field.a<=init.a||stringAt(field)!==key)break;
      const location=lineAt(top,field.pc);
      if(location===undefined||location<=initLine)break;
      if(callee?.opcode!==Opcode.GETGLOBAL||base?.opcode!==Opcode.GETGLOBAL){
        const value=unparen(store.values[0]!);
        const finish=localField(value,cursor+1,field.a,init.a,location);
        const put=finish===undefined?undefined:top.instructions[finish];
        if(finish===undefined||put?.opcode!==Opcode.SETTABLE||put.a!==callee?.a||
          put.b!==init.a||put.c!==field.a||lineAt(top,put.pc)!==location)break;
        cursor=finish+1; keys.add(key); fields.push({name:key,value});
        continue;
      }
      if([field.a,callee.a,base.a].some(a=>a<=init.a)||new Set([field.a,callee.a,base.a]).size!==3||
        base.a!==callee.a+1||[callee,base].some(i=>lineAt(top,i.pc)!==location))break;
      let next=cursor+3;
      const chain:string[]=[];
      for(;next<cursor+11;next++){
        const step=top.instructions[next];
        if(step?.opcode!==Opcode.GETTABLEKS||step.a!==base.a||step.b!==base.a||lineAt(top,step.pc)!==location)break;
        const name=stringAt(step);
        if(!name)break;
        chain.push(name);
      }
      const [call,write]=top.instructions.slice(next,next+2);
      if(!chain.length||call?.opcode!==Opcode.CALL||write?.opcode!==Opcode.SETTABLE||
        call.a!==callee.a||call.b!==2||call.c!==2||write.a!==callee.a||write.b!==init.a||write.c!==field.a||
        [call,write].some(i=>lineAt(top,i.pc)!==location))break;
      let expression=unparen(store.values[0]!);
      let predecessor:typeof stmt|undefined;
      if(index===0&&expression.kind==="identifier"){
        const prior=input[offset-1];
        const local=prior&&owners.get(prior);
        if(prior?.kind!=="local"||prior.debugDeclaration||prior.definition?.debugName||
          prior.names.length!==1||prior.values.length!==1||prior.types?.some(Boolean)||
          !local||local.captured||local.writes.length||local.reads.length!==1||local.reads[0]!.node!==expression)break;
        predecessor=prior;
        expression=unparen(prior.values[0]!);
      }
      if(expression.kind!=="call"||expression.open||expression.evaluation?.ownerProtoId!==top.id||
        rawPcBySite.get(expression.evaluation.pc)!==call.pc||expression.callee.kind!=="identifier"||expression.callee.name!==stringAt(callee)||
        expression.args.length!==1)break;
      let a:Expression|undefined=expression.args[0]!;
      for(let j=chain.length-1;j>=0;j--)
        a=a?.kind==="property"&&a.name===chain[j]?a.object:undefined;
      if(a?.kind!=="identifier"||a.name!==stringAt(base)||localReads.has(expression.callee)||localReads.has(a))break;
      cursor=next+2;
      alias??=predecessor;
      keys.add(key);fields.push({name:key,value:expression});
    }
    const count=fields.length-table.fields.length;
    if(count<3||!matchesAllocation(fields,init))continue;
    const last=top.instructions[cursor-1]!.pc;
    if(top.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>init.pc&&i.jumpTarget<=last))continue;
    const before=offset-(alias?1:0);
    const record={...table,fields};
    const use=input[offset+1+count],call=use?.kind==="local"&&use.values.length===1?use.values[0]:undefined;
    const native=top.instructions[cursor];
    if(use?.kind==="local"&&call?.kind==="call"&&!call.open&&call.args.length===1&&
      cell.reads.length===count+1&&cell.reads.some(r=>r.statement===use&&r.node===call.args[0])&&
      call.evaluation?.ownerProtoId===top.id&&native?.opcode===Opcode.CALL&&rawPcBySite.get(call.evaluation.pc)===native.pc&&
      native.a+1===init.a&&native.b===2&&native.c===2&&lineAt(top,native.pc)===initLine){
      const callee=unparen(call.callee);
      const binding=callee.kind==="identifier"?localReads.get(callee):undefined;
      const def=binding?.declaration.kind==="local"?binding.declaration.definition:undefined;
      const sourceAt=def?.prototypeId===top.id?locations.get(def.pc):undefined;
      if(binding&&!binding.captured&&!binding.writes.length&&def&&sourceAt!==undefined&&sourceAt<start&&
        top.instructions[sourceAt]?.defs.includes(def.register)&&
        !top.instructions.slice(sourceAt+1,cursor).some(i=>i.defs.includes(def.register))){
        const copy=top.instructions[start-1];
        const target=def.register===native.a?sourceAt:
          copy?.opcode===Opcode.MOVE&&copy.a===native.a&&copy.b===def.register?start-1:undefined;
        if(target!==undefined&&!top.instructions.slice(target+1,cursor).some(i=>i.defs.includes(native.a))&&
          !top.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>top.instructions[target]!.pc&&i.jumpTarget<=native.pc)){
          const aliasDeclaration=binding.declaration;
          const prior=aliasDeclaration.kind==="local"&&aliasDeclaration.values.length===1?aliasDeclaration.values[0]:undefined;
          // A split property callee can be put back into its exact native
          // evaluation point, before constructing the record. Keep parentheses
          // so the lookup does not turn into a builtin fastcall.
          const rejoin=def.register===native.a&&sourceAt===start-1&&top.instructions[sourceAt]?.opcode===Opcode.GETTABLEKS&&
            input[before-1]===aliasDeclaration&&aliasDeclaration.kind==="local"&&!aliasDeclaration.debugDeclaration&&
            !def.debugName&&!aliasDeclaration.types?.some(Boolean)&&binding.reads.length===1&&prior?.kind==="property";
          return {...ast,body:{...ast.body,statements:[
            ...input.slice(0,before-(rejoin?1:0)),
            {...use,values:[{...call,callee:rejoin?{kind:"paren",expression:prior}:call.callee,args:[record]}]},
            ...input.slice(offset+2+count),
          ]}};
        }
      }
    }
    return {...ast,body:{...ast.body,statements:[...input.slice(0,before),
      {...stmt,values:[record]},...input.slice(offset+1+count)]}};
  }
  return ast;
}
