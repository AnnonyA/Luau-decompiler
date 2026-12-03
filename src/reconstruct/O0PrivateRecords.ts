import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Expression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt, type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Luau O0 can encode a named constructor field as a constant-key SETTABLE.
 * Recognize one contiguous sequence of those ordinary fixed-result call
 * packets. The native table can't leak into any of the global lookups/calls.
 * Keep the original allocation and store order, including non-initial stores. */
export function recoverO0PrivateRecords(ast:Chunk,raw:BytecodeModule):Chunk {
  const input=ast.body.statements;
  const top=raw.prototypes[raw.mainProtoId];
  if(!top?.lineInfo||!top.instructions.some(i=>i.opcode===Opcode.SETTABLE))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map(bindings.filter(b=>b.declaration.kind==="local"&&b.declaration.names.length===1).map(b=>[b.declaration,b]));
  const localReads=new Set<object>();
  for(const binding of bindings)for(const {node} of binding.reads)localReads.add(node);
  const locations=new Map(top.instructions.map((i,n)=>[i.pc,n]));
  const stringAt=(i:typeof top.instructions[number]|undefined)=>{
    const c=i?.constantIndex===undefined?undefined:top.constants[i.constantIndex];
    return c?.kind==="string"?c.value:undefined;
  };
  const unparen=(expr:Expression)=>{while(expr.kind==="paren")expr=expr.expression;return expr;};
  for(let offset=0;offset<input.length;offset++){
    const stmt=input[offset];
    if(stmt?.kind!=="local"||stmt.names.length!==1||stmt.values.length!==1||stmt.debugDeclaration)continue;
    const table=stmt.values[0],site=table?.kind==="table"?table.nativeTableSite:undefined;
    if(!table||table.kind!=="table"||table.fields.length||!site||site.ownerProtoId!==top.id)continue;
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
    const fields:TableField[]=[], keys=new Set<string>();
    let cursor=start+1;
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
      if(field?.opcode!==Opcode.LOADK||callee?.opcode!==Opcode.GETGLOBAL||base?.opcode!==Opcode.GETGLOBAL||
        [field.a,callee.a,base.a].some(a=>a<=init.a)||new Set([field.a,callee.a,base.a]).size!==3||
        base.a!==callee.a+1||stringAt(field)!==key)break;
      const location=lineAt(top,field.pc);
      if(location===undefined||location<=initLine||[callee,base].some(i=>lineAt(top,i.pc)!==location))break;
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
        expression.evaluation.pc!==call.pc||expression.callee.kind!=="identifier"||expression.callee.name!==stringAt(callee)||
        expression.args.length!==1)break;
      let a:Expression|undefined=expression.args[0]!;
      for(let j=chain.length-1;j>=0;j--)
        a=a?.kind==="property"&&a.name===chain[j]?a.object:undefined;
      if(a?.kind!=="identifier"||a.name!==stringAt(base)||localReads.has(expression.callee)||localReads.has(a))break;
      cursor=next+2;
      alias??=predecessor;
      keys.add(key);fields.push({name:key,value:expression});
    }
    const count=fields.length;
    if(count<3)continue;
    if(initNew&&Math.ceil(Math.log2(count))+1!==init.b)continue;
    if(template?.kind==="table"&&(template.keys.length!==count||template.keys.some((key,index)=>{
      const constant=top.constants[key];
      return constant?.kind!=="string"||constant.value!==fields[index]!.name;
    })))continue;
    const last=top.instructions[cursor-1]!.pc;
    if(top.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>init.pc&&i.jumpTarget<=last))continue;
    const before=offset-(alias?1:0);
    return {...ast,body:{...ast.body,statements:[...input.slice(0,before),
      {...stmt,values:[{...table,fields}]},...input.slice(offset+1+count)]}};
  }
  return ast;
}
