import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Expression|Statement|Chunk["body"];
type Call=Extract<Expression,{kind:"call"}>;
type Use={source:LexicalBinding;dictionary:boolean;keyOnly?:boolean};

/** Recover the element/key arguments of a test over a standard collection.
 * Its return is only tested for truthiness, so it remains any, never boolean. */
export function recoverCollectionPredicateContracts(
  ast:Chunk,nativeNames:ReadonlySet<string>=new Set(),preserveCasing=true,
):Chunk {
  const tail=ast.body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const top=tail.values[0]!;
  const exportBinding=top.kind==="identifier"?owners.get(top):undefined;
  const candidate=top.kind==="function-expr"?top:exportBinding&&!exportBinding.writes.length?exportBinding.declaration:undefined;
  if(!candidate||(candidate.kind!=="function-decl"&&candidate.kind!=="function-expr")||candidate.isVararg)return ast;
  const fn=candidate;
  function provedCounter():LexicalBinding|undefined {
    const terminal=fn.body.statements.at(-1);
    if(terminal?.kind!=="return"||terminal.values.length!==1)return;
    const counter=owners.get(terminal.values[0]!),decl=counter?.declaration;
    if(!counter||counter.scope!==fn.body||counter.captured||decl?.kind!=="local"||
       decl.names.length!==1||decl.values.length!==1||decl.values[0]?.kind!=="literal"||
       typeof decl.values[0].value!=="number"||!counter.writes.length)return;
    if(!counter.writes.every(({node,statement})=>{
      if(owners.get(node)!==counter)return false;
      if(statement.kind==="compound-assign")
        return (statement.op==="+"||statement.op==="-")&&statement.target===node&&
          statement.value.kind==="literal"&&typeof statement.value.value==="number";
      if(statement.kind!=="assign"||statement.targets.length!==1||statement.targets[0]!==node||statement.values.length!==1)return false;
      const v=statement.values[0]!;
      return v.kind==="binary"&&(v.op==="+"||v.op==="-")&&owners.get(v.left)===counter&&
        v.right.kind==="literal"&&typeof v.right.value==="number";
    }))return;
    const todo:unknown[]=[fn.body];
    while(todo.length){
      const child=todo.pop();
      if(!child||typeof child!=="object")continue;
      const n=child as Node;
      if(n.kind==="function-decl"||n.kind==="function-expr")continue;
      if(n.kind==="return"&&(n.values.length!==1||owners.get(n.values[0]!)!==counter))return;
      todo.push(...Object.values(child));
    }
    return counter;
  }
  function provedOptionalIndex():boolean {
    const terminal=fn.body.statements.at(-1);
    // A missing match may fall through, return no values, or return one nil.
    // Type presentation never inserts or changes any of those returns.
    if(terminal?.kind!=="numeric-for"&&
       !(terminal?.kind==="return"&&(terminal.values.length===0||
         terminal.values.length===1&&terminal.values[0]?.kind==="literal"&&terminal.values[0].value===null)))return false;
    const todo:unknown[]=[fn.body];
    let found=false;
    while(todo.length){
      const child=todo.pop();
      if(!child||typeof child!=="object")continue;
      const n=child as Node;
      if(n.kind==="function-decl"||n.kind==="function-expr")continue;
      if(n.kind==="return"){
        const e=n.values[0];
        if(n.values.length>1)return false;
        if(e&&(e.kind!=="literal"||e.value!==null)){
          const b=e&&owners.get(e);
          if(!b||b.captured||b.writes.length||b.declaration.kind!=="numeric-for")return false;
          found=true;
        }
      }
      todo.push(...Object.values(child));
    }
    return found;
  }
  const counter=provedCounter();
  const returnType=fn.returnType??(counter?"number":provedOptionalIndex()?"number?":undefined);
  if(!returnType)return ast;

  const parents=new Map<object,Node>(), ambiguous=new Set<object>();
  const usedTypes=new Set<string>();
  function visit(value:unknown,parent?:Node):void{
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach(child=>visit(child,parent));return;}
    if(parent){
      if(parents.has(value)&&parents.get(value)!==parent)ambiguous.add(value);
      else parents.set(value,parent);
    }
    const n=value as Node;
    for(const [k,v] of Object.entries(value)){
      if(k==="types"||k==="paramTypes"||k==="returnType"||k==="genericParams"||k==="varargType"){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])usedTypes.add(name);
      }else visit(v,typeof n.kind==="string"?n:parent);
    }
  }
  visit(fn);
  function isTest(call:Call):boolean{
    let value:Node=call;
    for(let depth=0;depth<12&&!ambiguous.has(value);depth++){
      const p=parents.get(value);
      if(!p)return false;
      if((p.kind==="if"||p.kind==="if-expr")&&p.test===value)return true;
      if(p.kind!=="paren"&&!(p.kind==="unary"&&p.op==="not")&&
        !(p.kind==="binary"&&(p.op==="and"||p.op==="or")))return false;
      value=p;
    }
    return false;
  }
  function usedAsPredicate(call:Call):Use|undefined{
    if(call.open||!isTest(call))return;
    if(call.args.length===2){
      const [item,collection]=call.args;
      const k=owners.get(item!),source=owners.get(collection!);
      if(!k||!source||k.declarationIndex!==0||k.captured||k.writes.length||k.declaration.kind!=="generic-for"||
         source.declaration!==fn||source.scope!==fn.body||source.writes.length||source.declarationIndex===undefined)return;
      const iter=k.declaration.iterators[0];
      if(k.declaration.iterators.length!==1||iter?.kind!=="call"||iter.open||iter.callee.kind!=="identifier"||
         iter.callee.name!=="pairs"||owners.has(iter.callee)||globalWrites.has("pairs")||
         iter.args.length!==1||owners.get(iter.args[0]!)!==source)return;
      return {source,dictionary:true,keyOnly:true};
    }
    if(call.args.length!==3)return;
    const [value,key,array]=call.args;
    const v=owners.get(value!),k=owners.get(key!),a=owners.get(array!);
    if(value?.kind==="index"&&k?.declaration.kind==="numeric-for"&&!k.writes.length&&!k.captured&&
       owners.get(value.key)===k&&a&&owners.get(value.table)===a&&a.declaration===fn&&
       a.scope===fn.body&&!a.writes.length&&a.declarationIndex!==undefined)
      return {source:a,dictionary:false};
    if(!v||!k||!a||v.captured||k.captured||v.writes.length||k.writes.length||
      v.declarationIndex!==1||k.declarationIndex!==0||
      v.declaration!==k.declaration||k.declaration.kind!=="generic-for"||
      a.declaration!==fn||a.scope!==fn.body||a.writes.length||a.declarationIndex===undefined)return;
    const iter=k.declaration.iterators[0];
    if(k.declaration.iterators.length!==1||iter?.kind!=="call"||iter.open||
      iter.callee.kind!=="identifier"||owners.has(iter.callee)||globalWrites.has(iter.callee.name)||
      !["pairs","ipairs"].includes(iter.callee.name)||iter.args.length!==1||owners.get(iter.args[0]!)!==a)return;
    return {source:a,dictionary:iter.callee.name==="pairs"};
  }
  for(const b of bindings){
    if(b.declaration!==fn||b.scope!==fn.body||b.declarationIndex===undefined||
      fn.paramTypes?.[b.declarationIndex]||b.captured||b.writes.length>1||!b.reads.length)continue;
    const allowed=new Set<object>();
    const optional=b.writes.length===1;
    if(optional){
      const write=b.writes[0]!.statement;
      if(write.kind!=="assign"||write.targets.length!==1||owners.get(write.targets[0]!)!==b||write.values.length!==1)continue;
      const selected=write.values[0]!;
      if(selected.kind!=="if-expr"||selected.branches.length||owners.get(selected.consequent)!==b||
        selected.test.kind!=="binary"||selected.test.op!=="=="||
        selected.test.right.kind!=="literal"||selected.test.right.value!=="function")continue;
      const call=selected.test.left;
      if(call.kind!=="call"||call.open||call.callee.kind!=="identifier"||owners.has(call.callee)||
        globalWrites.has(call.callee.name)||!["type","typeof"].includes(call.callee.name)||
        call.args.length!==1||owners.get(call.args[0]!)!==b)continue;
      allowed.add(selected.consequent);allowed.add(call.args[0]!);
    }
    let use:Use|undefined,calls=0;
    const predicateCalls=new Set<Call>();
    const consistent=b.reads.every(({node})=>{
      if(ambiguous.has(node)||owners.get(node)!==b)return false;
      if(allowed.has(node))return true;
      const parent=parents.get(node);
      if(parent?.kind!=="call"||parent.callee!==node)return false;
      const next=usedAsPredicate(parent);
      if(!next||use&&(use.source!==next.source||use.dictionary!==next.dictionary||!!use.keyOnly!==!!next.keyOnly))return false;
      use=next;calls++;predicateCalls.add(parent);
      return true;
    });
    if(!consistent||!use||!calls||use.source===b)continue;
    const {source,dictionary,keyOnly}=use;
    const generics=dictionary&&!keyOnly?["K","V"]:["T"];
    const aggregate=keyOnly?"{ [T]: any }":dictionary?"{ [K]: V }":"{ T }";
    const sourceIndex=source.declarationIndex!;
    if(fn.genericParams){
      if(fn.genericParams.join(",")!==generics.join(",")||fn.paramTypes?.[sourceIndex]!==aggregate)continue;
    }else if(generics.some(n=>usedTypes.has(n))||fn.paramTypes?.[sourceIndex]||returnType!=="boolean"&&returnType!=="number"&&returnType!=="number?")continue;
    const signature=keyOnly?"(item: T, set: { [T]: any }) -> any":dictionary?"(value: V, key: K, dictionary: { [K]: V }) -> any":"(value: T, index: number, array: { T }) -> any";
    const params=fn.paramTypes?.slice()??[];
    params[sourceIndex]=aggregate;
    params[b.declarationIndex]=optional?`(${signature})?`:signature;
    fn.genericParams=generics;
    fn.paramTypes=params;
    fn.returnType=returnType;
    // A counter is named only after proving every update and exit, as well
    // as the traversal predicate. Keep all debug-backed names and type uses.
    const decl=counter?.declaration;
    const countsMatches=counter&&decl?.kind==="local"&&decl.values[0]?.kind==="literal"&&
      decl.values[0].value===0&&counter.writes.every(({statement})=>{
        const block=parents.get(statement),guard=block&&parents.get(block);
        if(ambiguous.has(statement)||!block||block.kind!=="block"||ambiguous.has(block)||
           guard?.kind!=="if"||guard.consequent!==block||
           guard.test.kind!=="call"||!predicateCalls.has(guard.test)||block.statements.length!==1)return false;
        if(statement.kind==="compound-assign")
          return statement.op==="+"&&statement.value.kind==="literal"&&statement.value.value===1;
        if(statement.kind!=="assign")return false;
        const step=statement.values[0]!;
        return step.kind==="binary"&&step.op==="+"&&step.right.kind==="literal"&&step.right.value===1;
      });
    if(preserveCasing&&countsMatches&&counter&&decl?.kind==="local"&&
       /^(?:calls|count|total|result)\d*$/.test(counter.name)&&
       !nativeNames.has(counter.name)&&!globals.has(counter.name)&&!globals.has("counter")&&
       !usedTypes.has(counter.name)&&!usedTypes.has("counter")&&
       !bindings.some(x=>x.name==="counter")&&
       [...counter.reads,...counter.writes].every(r=>!r.declarationRoot&&owners.get(r.node)===counter)){
      const renames=new Map<object,object>([[decl.names,["counter"]]]);
      for(const {node} of [...counter.reads,...counter.writes])renames.set(node,{...node,name:"counter"});
      return replaceReferences(ast,renames);
    }
    break;
  }
  return ast;
}
