import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {forEachIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
type Local=Extract<Statement,{kind:"local"}>;
const safeOpcode=new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,
  Opcode.GETUPVAL,Opcode.NOP,Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MOD,Opcode.POW,Opcode.IDIV,
  Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK,Opcode.MODK,Opcode.POWK,Opcode.IDIVK,
  Opcode.SUBRK,Opcode.DIVRK,Opcode.MINUS,Opcode.NOT,Opcode.LENGTH,Opcode.CONCAT]);
const operators=new Set(["+","-","*","/","%","^","//",".."]);
const producer=new Set([...safeOpcode].filter(op=>![Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,
  Opcode.LOADKX,Opcode.GETUPVAL,Opcode.NOP].includes(op)));

/** Merge only synthetic single-local pressure scopes when every moved
 * lifetime was still rooted in its original physical register. Arithmetic
 * is not treated as pure: a metamethod can allocate a collectable object
 * which another operand subsequently observes. No instructions or reads
 * move, no lexical bindings change, and no native branch may enter a packet. */
export function recoverPressureLifetimePackets(ast:Chunk,mod:BytecodeModule):Chunk{
  const budgetAt=new Map<Statement,number>();
  let thereArePackets=false;
  function track(value:unknown,visible:number){
    if(!value||typeof value!=="object")return;
    const node=value as Block|Statement|Expression;
    if(node.kind==="function-decl"||node.kind==="function-expr"){
      track(node.body,node.params.length+(node.kind==="function-decl"&&node.name.includes(":")?1:0));
      return;
    }
    if(node.kind==="block"){
      for(const row of node.statements){
        if(row.kind==="do"&&row.registerPressure&&row.body.statements.length===1){
          const old=budgetAt.get(row)??0;
          budgetAt.set(row,Math.max(old,visible));thereArePackets=true;
        }
        track(row,visible);
        if(row.kind==="local")visible+=row.names.length;
        if(row.kind==="function-decl"&&row.local)visible++;
      }
      return;
    }
    if(node.kind==="numeric-for"||node.kind==="generic-for"){
      track(node.body,visible+(node.kind==="generic-for"?node.names.length+5:6));
      if(node.kind==="generic-for")track(node.iterators,visible);
      else{track(node.start,visible);track(node.stop,visible);track(node.step,visible);}
      return;
    }
    for(const child of Object.values(node))track(child,visible);
  }
  track(ast.body,0);
  // The preceding lifetime pass owns a fresh AST. Remove its temporary
  // origin marks once collected; ancestors may have cloned the block,
  // so object identity alone could not carry them through that pass.
  const clear=(value:unknown)=>{
    if(!value||typeof value!=="object")return;
    const row=value as Statement;
    if(row.kind==="do")delete row.registerPressure;
    for(const child of Object.values(value))clear(child);
  };
  clear(ast.body);
  if(!thereArePackets)return ast;
  const {bindings}=analyzeBindings(ast.body),decls=new Map<Local,LexicalBinding>(),refs=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)decls.set(b.declaration,b);
    for(const r of b.reads)refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  const native=new Map<number,ReturnType<typeof witness>>();
  function witness(id:number){
    const norm=mod.prototypes[id],raw=norm&&normalizationSource(norm);
    if(!norm||!raw||raw.instructions.length>100_000)return;
    const positions=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const jumps=new Set(raw.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    return {ops:raw.instructions,index:(rawPc:number)=>positions.get(rawPc),jumps,limit:raw.maxStackSize};
  }
  function expression(e:Expression,names:Set<string>,limit:{left:number}):boolean{
    if(--limit.left<0)return false;
    switch(e.kind){
      case "identifier":return !names.has(e.name)&&!!refs.get(e);
      case "literal":return true;
      case "paren":return expression(e.expression,names,limit);
      case "unary":return expression(e.argument,names,limit);
      case "binary":return operators.has(e.op)&&expression(e.left,names,limit)&&expression(e.right,names,limit);
      default:return false;
    }
  }
  const rawTail=new Set([Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETTABLEKS]);
  /** An entire small straight scalar frame can retain the original lexical
   * owner. Only when all formerly split cells remain native stack roots until
   * the unique fixed RETURN, this stronger proof can erase their boundaries. */
  function flatFrame(b:Block):Block|undefined{
    const rows=b.statements,first=rows.findIndex(s=>budgetAt.has(s));
    const exit=rows.at(-1);
    if(first<0||exit?.kind!=="return"||exit.values.length<1||exit.values.length>12||
       rows.length-first<12||rows.length-first>180)return;
    const visible=budgetAt.get(rows[first]!)!;
    if(visible+rows.length-first>176)return;
    const moved=new Set<string>(),slots=new Set<number>(),out:Statement[]=[];
    let owner:number|undefined,previous=-1,start=-1,groups=0;
    let site:ReturnType<typeof witness>;
    for(let i=first;i<rows.length-1;i++){
      const row=rows[i]!,split=budgetAt.has(row)&&row.kind==="do";
      const stmt=split?row.body.statements[0]:row;
      if(stmt?.kind!=="local"||stmt.names.length!==1||stmt.values.length!==1||
         !expression(stmt.values[0]!,moved,{left:28}))return;
      const name=stmt.names[0]!,origin=stmt.definition??stmt.discardedRegister,binding=decls.get(stmt);
      if(!origin||moved.has(name)||!binding||split&&(binding.captured||binding.reads.length||binding.writes.length))return;
      if(owner===undefined){
        owner=origin.prototypeId;
        if(!native.has(owner))native.set(owner,witness(owner));
        site=native.get(owner);
        if(!site||site.limit>192||site.ops.length>1500)return;
      }
      if(!site||origin.prototypeId!==owner)return;
      const at=site.index(origin.pc);
      if(at===undefined||at<=previous)return;
      const op=site.ops[at]!;
      if(!safeOpcode.has(op.opcode)||op.defs.length!==1||op.defs[0]!==origin.register)return;
      if(split){
        if(!producer.has(op.opcode)||slots.has(origin.register))return;
        moved.add(name);slots.add(origin.register);groups++;
      }
      if(start<0)start=at;
      previous=at;out.push(stmt);
    }
    if(!site||groups<10||slots.size!==groups||start<0)return;
    let collision=false;
    forEachIdentifier(exit,name=>{if(moved.has(name))collision=true;});
    if(collision)return;
    const last=site.ops.at(-1)!;
    // Make sure the block is the final acyclic region of the prototype, not a
    // nested synthetic tail that can return to another owner.
    if(last.opcode!==Opcode.RETURN||last.b!==exit.values.length+1||
       site.ops.slice(0,start).some(op=>op.jumpTarget!==undefined&&op.jumpTarget>=site!.ops[start]!.pc))return;
    const maximum=Math.max(...slots), live=new Set<number>();
    const movedAt=new Map<number,number>();
    for(let i=first;i<rows.length-1;i++){
      const s=rows[i]!;
      if(!budgetAt.has(s)||s.kind!=="do")continue;
      const local=s.body.statements[0] as Local,origin=local.definition??local.discardedRegister;
      const index=site.index(origin!.pc)!;movedAt.set(index,origin!.register);
    }
    for(let i=start;i<site.ops.length-1;i++){
      const op=site.ops[i]!;
      if(op.jumpTarget!==undefined||site.jumps.has(op.pc)||op.defs.some(reg=>live.has(reg)))return;
      if(!safeOpcode.has(op.opcode)){
        if(i<=previous||(!rawTail.has(op.opcode)&&!(op.opcode===Opcode.CALL&&op.a>maximum&&op.b!==0&&op.c!==0)))return;
      }
      const slot=movedAt.get(i);if(slot!==undefined)live.add(slot);
    }
    return {...b,statements:[...rows.slice(0,first),...out,exit]};
  }
  const result=rewriteBlocks(ast.body,(b,root)=>{
    const flat=root?flatFrame(b):undefined;
    if(flat)return flat;
    const out:Statement[]=[];
    let changed=false;
    for(let i=0;i<b.statements.length;){
      const start=i,first=b.statements[i]!;
      const names=new Set<string>(),slots=new Set<number>(),members:Local[]=[];
      let owner:number|undefined,previous:number|undefined;
      while(i<b.statements.length&&members.length<16){
        const row=b.statements[i]!,visible=budgetAt.get(row);
        if(visible===undefined||visible+members.length+1>130||row.kind!=="do"||
           row.body.statements.length!==1)break;
        const local=row.body.statements[0]!,origin=local.kind==="local"?(local.definition??local.discardedRegister):undefined;
        if(local.kind!=="local"||local.names.length!==1||local.values.length!==1||!origin||
           owner!==undefined&&origin.prototypeId!==owner)break;
        const name=local.names[0]!,binding=decls.get(local);
        if(!binding||binding.captured||binding.reads.length||binding.writes.length||
           names.has(name)||slots.has(origin.register)||!expression(local.values[0]!,names,{left:46}))break;
        if(!native.has(origin.prototypeId))native.set(origin.prototypeId,witness(origin.prototypeId));
        const site=native.get(origin.prototypeId),at=site?.index(origin.pc);
        if(!site||at===undefined||previous!==undefined&&(at<=previous||at-previous>30))break;
        const exact=site.ops[at]!;
        if(!producer.has(exact.opcode)||exact.defs.length!==1||exact.defs[0]!==origin.register)break;
        let proved=true;
        if(previous!==undefined)for(let j=previous+1;j<=at;j++){
          const op=site.ops[j]!;
          if(!safeOpcode.has(op.opcode)||op.jumpTarget!==undefined||site.jumps.has(op.pc)||
             op.defs.some(reg=>slots.has(reg))){proved=false;break;}
        }
        if(!proved)break;
        owner=origin.prototypeId;previous=at;names.add(name);slots.add(origin.register);members.push(local);i++;
      }
      if(members.length<2){out.push(first);i=start+1;continue;}
      out.push({kind:"do",body:block(members)});
      changed=true;
    }
    return changed?{...b,statements:out}:b;
  });
  return result===ast.body?ast:{...ast,body:result};
}
