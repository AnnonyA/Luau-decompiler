import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Expression|Statement;
type Call=Extract<Expression,{kind:"call"}>;
const predicateOperators=new Set(["filter","count","some","every","findIf","findWhere","findWhereLast","partition","takeWhile","dropWhile"]);
function roleOf(name:string):"predicate"|"mapper"|"reducer"|"comparator"|undefined {
  const tail=name.split(/[.:]/).at(-1)??"";
  return predicateOperators.has(tail)?"predicate":tail==="map"?"mapper":tail==="reduce"?"reducer":tail==="sort"?"comparator":undefined;
}

/** Name a stripped callback after its actual collection role. Never use
 * naming conventions alone, overwrite a native spelling, or change scope. */
export function recoverCollectionCallbackNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk {
  const {bindings,globals,globalWrites}=bindingEpoch(ast.body);
  const occupied=new Set([...globals,...bindings.map(b=>b.name)]);
  const candidates=bindings.filter(b=>{
    const fn=b.declaration;
    return fn.kind==="function-decl"&&b.scope===fn.body&&b.declarationIndex!==undefined&&
      !!roleOf(fn.name)&&!occupied.has(roleOf(fn.name)!)&&
      (roleOf(fn.name)==="comparator"?/^(?:p|arg|callback)\d*$/:/^callback\d*$/).test(b.name)&&!nativeNames.has(b.name)&&
      !globals.has(b.name)&&!b.captured&&b.reads.length>0&&b.reads.length<=12&&b.writes.length<=1;
  });
  if(!candidates.length)return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const binding of bindings) for(const {node} of [...binding.reads,...binding.writes]){
    if(!owners.has(node))owners.set(node,binding);
    else if(owners.get(node)!==binding)owners.set(node,null);
  }
  const parents=new Map<object,Node>();
  const ambiguous=new Set<object>(), typeNames=new Set<string>();
  let tableChanged=globalWrites.has("table");
  const tableTarget=(target:Expression):boolean=>{
    const root=target.kind==="property"?target.object:target.kind==="index"?target.table:undefined;
    return root?.kind==="identifier"&&root.name==="table"&&!owners.has(root);
  };
  function visit(value:unknown,parent?:Node):void {
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach(child=>visit(child,parent));return;}
    if(parent) {
      if(parents.has(value)&&parents.get(value)!==parent)ambiguous.add(value);
      else parents.set(value,parent);
    }
    const node=value as Node;
    if(node.kind==="assign"&&node.targets.some(tableTarget)||
       node.kind==="compound-assign"&&tableTarget(node.target)||
       node.kind==="function-decl"&&!node.local&&/^table[.:]/.test(node.name))tableChanged=true;
    const next=typeof node.kind==="string"?node:parent;
    for(const [key,child] of Object.entries(value)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(key)){
        for(const type of Array.isArray(child)?child:[child])if(typeof type==="string")
          for(const name of type.match(/[A-Za-z_]\w*/g)??[])typeNames.add(name);
      }else visit(child,next);
    }
  }
  visit(ast.body);
  function condition(value:Node):Node|undefined{
    let expr=value;
    for(let depth=0;depth<8&&!ambiguous.has(expr);depth++){
      const parent=parents.get(expr);
      if(!parent)return;
      if((parent.kind==="if"||parent.kind==="if-expr")&&parent.test===expr)return parent;
      if(parent.kind!=="paren"&&!(parent.kind==="unary"&&parent.op==="not")&&
        !(parent.kind==="binary"&&(parent.op==="and"||parent.op==="or")))return;
      expr=parent;
    }
  }
  function collectionCall(call:Call,binding:LexicalBinding):boolean{
    if(call.open||call.args.length<1||call.args.length>4)return false;
    let expr:object=call;
    for(let depth=0;depth<16&&!ambiguous.has(expr);depth++){
      const p=parents.get(expr);
      if(!p||p===binding.declaration)return false;
      if(p.kind==="generic-for"||p.kind==="numeric-for"){
        if(call.args.some(arg=>arg.kind==="identifier"&&owners.get(arg)?.declaration===p))return true;
      }
      expr=p;
    }
    return false;
  }
  const returned=(b:LexicalBinding):boolean=>b.reads.some(({node,statement})=>
    statement.kind==="return"&&statement.values.length===1&&statement.values[0]===node);
  function outputTable(value:Expression):boolean {
    if(value.kind!=="identifier")return false;
    const b=owners.get(value);
    return !!b&&!b.captured&&!b.writes.length&&b.declaration.kind==="local"&&
      b.declaration.values[b.declarationIndex??0]?.kind==="table"&&returned(b);
  }
  function mapStore(value:Expression):boolean {
    const parent=parents.get(value);
    if(!parent||ambiguous.has(value))return false;
    if(parent.kind==="assign"&&parent.targets.length===1&&parent.targets[0]?.kind==="index"&&
      parent.values.length===1&&parent.values[0]===value)return outputTable(parent.targets[0].table);
    if(parent.kind==="index"&&parent.key===value){
      const store=parents.get(parent);
      return store?.kind==="assign"&&store.targets.length===1&&store.targets[0]===parent&&outputTable(parent.table);
    }
    return parent.kind==="call"&&parent.callee.kind==="property"&&parent.callee.name==="insert"&&
      parent.callee.object.kind==="identifier"&&parent.callee.object.name==="table"&&!owners.has(parent.callee.object)&&
      !tableChanged&&parent.args.length===2&&parent.args[1]===value&&outputTable(parent.args[0]!);
  }
  function nilTest(value:Expression):boolean {
    const p=parents.get(value);
    if(p?.kind!=="binary"||(p.op!=="=="&&p.op!=="~=")||!condition(p))return false;
    const other=p.left===value?p.right:p.left;
    return other.kind==="literal"&&other.value===null;
  }
  function maps(call:Call):boolean {
    if(mapStore(call))return true;
    const parent=parents.get(call);
    return parent?.kind==="local"&&parent.values.length===1&&parent.values[0]===call&&bindings.some(b=>
      b.declaration===parent&&!b.captured&&!b.writes.length&&b.reads.length<=4&&
      b.reads.some(r=>mapStore(r.node))&&b.reads.every(r=>mapStore(r.node)||nilTest(r.node)));
  }
  function reduces(call:Call):boolean {
    const parent=parents.get(call),first=call.args[0];
    if(parent?.kind!=="assign"||parent.values.length!==1||parent.values[0]!==call||
       parent.targets.length!==1||first?.kind!=="identifier"||parent.targets[0]?.kind!=="identifier")return false;
    const into=owners.get(parent.targets[0]),from=owners.get(first);
    return !!into&&into===from&&!into.captured&&into.declaration.kind==="local"&&returned(into);
  }
  function sorter(call:Call,value:Expression):boolean {
    return call.callee.kind==="property"&&call.callee.name==="sort"&&
      call.callee.object.kind==="identifier"&&call.callee.object.name==="table"&&!owners.has(call.callee.object)&&
      !tableChanged&&!["getfenv","setfenv","_G","rawset"].some(n=>globals.has(n))&&
      !call.open&&call.args.length===2&&call.args[1]===value;
  }
  const replacements=new Map<object,object>();
  const namedFunctions=new Set<object>();
  for(const binding of candidates){
    const fn=binding.declaration;
    if(fn.kind!=="function-decl"||namedFunctions.has(fn))continue;
    const role=roleOf(fn.name)!;
    let calls=0;
    const defaults=new Set<Node>(), conditionalWrites=new Set<Statement>();
    const preserveReads=new Set<object>();
    // A direct conditional assignment can reuse the same formal in its
    // preserve arm. Prove the entire packet, not just a nearby type test.
    for(const {statement,node} of binding.writes){
      if(typeNames.has(role)||typeNames.has(binding.name)||statement.kind!=="assign"||statement.targets.length!==1||statement.targets[0]!==node||
        statement.values.length!==1||owners.get(node)!==binding||ambiguous.has(node))continue;
      const e=statement.values[0]!;
      if(e.kind!=="if-expr"||e.branches.length||e.test.kind!=="binary"||!["==","~="].includes(e.test.op)||
        ambiguous.has(e)||ambiguous.has(e.test))continue;
      const pair=[e.test.left,e.test.right] as const;
      const typeCall=pair[0].kind==="call"?pair[0]:pair[1];
      const tag=typeCall===pair[0]?pair[1]:pair[0];
      const preserved=e.test.op==="=="?e.consequent:e.alternate;
      if(tag.kind!=="literal"||tag.value!=="function"||typeCall.kind!=="call"||ambiguous.has(typeCall)||
        typeCall.open||typeCall.callee.kind!=="identifier"||
        !["type","typeof"].includes(typeCall.callee.name)||owners.has(typeCall.callee)||globalWrites.has(typeCall.callee.name)||
        typeCall.args.length!==1||owners.get(typeCall.args[0]!)!==binding||ambiguous.has(typeCall.args[0]!)||
        preserved.kind!=="identifier"||owners.get(preserved)!==binding||ambiguous.has(preserved))continue;
      conditionalWrites.add(statement);
      preserveReads.add(typeCall.args[0]!);preserveReads.add(preserved);
    }
    const valid=binding.reads.every(({node})=>{
      if(preserveReads.has(node))return true;
      const call=parents.get(node);
      if(ambiguous.has(node)||owners.get(node)!==binding||call?.kind!=="call")return false;
      if(role==="comparator"){
        if(!sorter(call,node))return false;
        calls++;
        return true;
      }
      if(call.callee===node){
        if(!collectionCall(call,binding)||
          !(role==="predicate"?condition(call):role==="mapper"?maps(call):reduces(call)))return false;
        calls++;
        return true;
      }
      if(call.callee.kind!=="identifier"||owners.has(call.callee)||globalWrites.has(call.callee.name)||!["type","typeof"].includes(call.callee.name)||
        call.args.length!==1||call.args[0]!==node)return false;
      const test=parents.get(call);
      if(test?.kind!=="binary"||!["==","~="].includes(test.op))return false;
      const value=test.left===call?test.right:test.left;
      const guard=condition(test);
      if(value.kind!=="literal"||value.value!=="function"||guard?.kind!=="if")return false;
      defaults.add(guard);
      return true;
    });
    if(!valid||!calls||!binding.writes.every(({node,statement})=>
      owners.get(node)===binding&&statement.kind==="assign"&&statement.targets.length===1&&
      (conditionalWrites.has(statement)||defaults.has(parents.get(parents.get(statement)!)!)))) continue;
    const params=fn.params.slice();
    params[binding.declarationIndex!]=role;
    replacements.set(fn.params,params);
    for(const {node} of [...binding.reads,...binding.writes])replacements.set(node,{...node,name:role});
    namedFunctions.add(fn);
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
