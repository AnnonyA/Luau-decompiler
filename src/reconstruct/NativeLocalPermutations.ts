import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type LocalDeclaration,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

type Update=LocalDeclaration&{definition:NonNullable<LocalDeclaration["definition"]>};
const update=(statement:Statement):statement is Update=>statement.kind==="local"&&statement.names.length===1&&
  statement.values.length===1&&statement.values[0]!.kind==="identifier"&&
  !!statement.definition?.debugName&&!statement.debugDeclaration;

/** Restore a Luau parallel permutation of already visible private cells.
 * Original physical MOVE staging proves which pre-state each destination
 * receives. Debug lifetimes and lexical liveness prevent turning an
 * ordinary local copy, a shadow or a captured old source into a write. */
export function recoverNativeLocalPermutations(ast:Chunk,module:BytecodeModule):Chunk{
  if(!module.prototypes.some(p=>p.locals.length>=2&&p.lineInfo))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const refs=new Map<object,LexicalBinding|null>();
  const scopes=new Map<Block,LexicalBinding[]>(),nameCounts=new Map<string,number>();
  for(const b of bindings){
    nameCounts.set(b.name,(nameCounts.get(b.name)??0)+1);
    const l=scopes.get(b.scope)??[];l.push(b);scopes.set(b.scope,l);
    for(const {node} of b.reads)refs.set(node,refs.has(node)?null:b);
  }
  const cache=new Map<number,ReturnType<typeof decode>>();
  function decode(id:number){
    const proto=module.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!raw?.lineInfo||raw.instructions.length>30_000||raw.locals.length<2)return;
    return {raw,positions:new Map(raw.instructions.map((op,i)=>[op.pc,i])),
      targets:new Set(raw.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]))};
  }
  const edits=new Map<object,object>();
  const walk=(block:Block)=>{
    const rows=block.statements, inScope=scopes.get(block)??[];
    const order=new Map(rows.map((s,i)=>[s,i]));
    const locals=new Map<Statement,LexicalBinding>();
    for(const b of inScope)if(b.declaration.kind==="local"&&b.declaration.names.length===1)locals.set(b.declaration,b);
    for(let j=0;j<rows.length-1;j++){
      const step=rows[j]!;
      if(!update(step))continue;
      const who=step.definition.prototypeId;
      if(!cache.has(who))cache.set(who,decode(who));
      const found=cache.get(who);if(!found)continue;
      const {raw,positions,targets}=found;
      const idx=positions.get(step.definition.pc),line=lineAt(raw,step.definition.pc);
      if(idx===undefined||!line)continue;
      let begin=idx,end=idx+1;
      const onLine=(i:number)=>raw.instructions[i]&&lineAt(raw,raw.instructions[i]!.pc)===line;
      while(begin>0&&idx-begin<=16&&onLine(begin-1))begin--;
      while(end<raw.instructions.length&&end-begin<=16&&onLine(end))end++;
      if(end-begin<3||end-begin>16)continue;
      const packet=raw.instructions.slice(begin,end);
      if(packet.some((op,i)=>op.opcode!==Opcode.MOVE||op.a===op.b||(i>0&&targets.has(op.pc))))continue;

      const changes:Update[]=[step];
      for(let k=j+1;k<rows.length&&changes.length<8;k++){
        const s=rows[k]!;
        if(!update(s)||s.definition.prototypeId!==who||lineAt(raw,s.definition.pc)!==line)break;
        changes.push(s);
      }
      if(changes.length<2||changes.length>=packet.length)continue;
      const declared=new Map<number,{old:LexicalBinding;fresh:LexicalBinding;statement:Update}>();
      const first=packet[0]!.pc,last=packet.at(-1)!.pc;
      const active=(r:number)=>raw.locals.filter(l=>l.register===r&&l.startPc<=first&&l.endPc>last);
      let valid=true;
      for(const s of changes){
        const {register,pc,debugName}=s.definition,writer=packet.find(i=>i.pc===pc);
        const debug=active(register);
        const old=inScope.find(b=>b.name===debugName&&b.declaration.kind==="local"&&
          (order.get(b.declaration)??Infinity)<j);
        const fresh=locals.get(s);
        if(!writer||writer.a!==register||declared.has(register)||debug.length!==1||debug[0]!.name!==debugName||
           !old||old.captured||old.writes.length||!fresh||fresh.captured||fresh.writes.length||!fresh.reads.length||
           nameCounts.get(old.name)!==1||
           old.reads.some(r=>r.declarationRoot||(order.get(r.statement)??Infinity)>=j+changes.length)||
           fresh.reads.some(r=>r.declarationRoot||refs.get(r.node)!==fresh||edits.has(r.node))){
          valid=false;break;
        }
        declared.set(register,{old,fresh,statement:s});
      }
      if(!valid)continue;
      const source=new Map([...declared.keys()].map(r=>[r,r]));
      for(const op of packet){
        const root=source.get(op.b),entry=declared.get(op.a);
        if(root===undefined||entry&&entry.statement.definition.pc!==op.pc||!entry&&active(op.a).length){
          valid=false;break;
        }
        source.set(op.a,root);
      }
      if(!valid||new Set([...declared.keys()].map(r=>source.get(r))).size!==declared.size)continue;
      const ordered=[...declared.keys()].sort((a,b)=>a-b);
      if(ordered.some(r=>refs.get(declared.get(r)!.statement.values[0]!)!==declared.get(source.get(r)!)?.old||
         source.get(r)===r))continue;
      // Unannotated source can acquire a synthetic type from its original
      // initializer. A restored write may invalidate that type. Do not
      // discard a possibly genuine typed declaration merely to coalesce it.
      const originalType=(binding:LexicalBinding)=>{
        const d=binding.declaration as LocalDeclaration;
        return d.types?.[binding.declarationIndex??0];
      };
      const changedTypes=ordered.filter(r=>{
        const old=declared.get(r)!.old,next=declared.get(source.get(r)!)!.old;
        const from=originalType(old);
        return !!from&&from!==originalType(next);
      });
      if(changedTypes.length&&raw.typeInfo?.length)continue;
      for(const r of changedTypes){
        const old=declared.get(r)!.old,d=old.declaration as LocalDeclaration;
        const prev=(edits.get(d)??d) as LocalDeclaration;
        const types=[...prev.types!];types[old.declarationIndex??0]=undefined;
        edits.set(d,{...prev,types});
      }
      const assignment:Statement={kind:"assign",targets:ordered.map(r=>ident(declared.get(r)!.old.name)),
        values:ordered.map(r=>ident(declared.get(source.get(r)!)!.old.name))};
      edits.set(step,assignment);
      // Keep an insertion placeholder only during tree rebuilding.
      for(const s of changes.slice(1))edits.set(s,omitted);
      for(const {old,fresh} of declared.values())for(const {node} of fresh.reads)edits.set(node,ident(old.name));
      j+=changes.length-1;
    }
  };
  const pending:unknown[]=[ast.body];
  while(pending.length){
    const node=pending.pop();
    if(!node||typeof node!=="object")continue;
    if((node as Block).kind==="block")walk(node as Block);
    for(const x of Object.values(node))if(x&&typeof x==="object")pending.push(x);
  }
  if(!edits.size)return ast;
  function apply<T>(value:T):T{
    if(!value||typeof value!=="object")return value;
    const node=edits.get(value)??value;
    if(Array.isArray(node))return node.filter(x=>edits.get(x)!==omitted).map(apply) as T;
    return Object.fromEntries(Object.entries(node).map(([k,v])=>[k,apply(v)])) as T;
  }
  return apply(ast);
}
const omitted={kind:"do",body:{kind:"block",statements:[]}} as const;
