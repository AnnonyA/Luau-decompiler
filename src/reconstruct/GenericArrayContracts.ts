import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Expression|Statement;
type Call=Extract<Expression,{kind:"call"}>;

/** Present a generic input/output relation only when every entry in a fresh
 * returned collection comes from a single formal's traversal. This runs after
 * all runtime recovery. Type names never become optimizer evidence. */
export function recoverGenericArrayContracts(
  ast:Chunk, nativeNames:ReadonlySet<string>=new Set(), preserveCasing=true,
):Chunk {
  const top=ast.body.statements.at(-1);
  if(top?.kind!=="return"||top.values.length!==1)return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("table")||globalWrites.has("ipairs")||
    ["getfenv","setfenv","_G","rawset"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const returned=top.values[0]!;
  const exported=returned.kind==="identifier"?owners.get(returned):undefined;
  const candidate=returned.kind==="function-expr"?returned:exported&&!exported.writes.length?exported.declaration:undefined;
  if(!candidate||(candidate.kind!=="function-expr"&&candidate.kind!=="function-decl")||candidate.varargType||
    candidate.returnType||candidate.genericParams?.length)return ast;
  const fn=candidate;
  const last=fn.body.statements.at(-1);
  if(last?.kind!=="return"||last.values.length!==1)return ast;
  const out=owners.get(last.values[0]!),d=out?.declaration;
  if(!out||out.scope!==fn.body||out.captured||out.writes.length||d?.kind!=="local"||
    d.names.length!==1||d.values.length!==1||d.values[0]?.kind!=="table"||
    d.values[0].fields.length)return ast;
  const parents=new Map<object,Node>(), ambiguous=new Set<object>();
  const returns:Extract<Statement,{kind:"return"}>[]=[];
  let tableWrites=false;
  function hasTypeConflict(value:unknown,name:string):boolean {
    if(!value||typeof value!=="object")return false;
    for(const [key,child] of Object.entries(value)){
      if(key==="types"||key==="paramTypes"||key==="returnType"||key==="varargType"||key==="genericParams"){
        const list=Array.isArray(child)?child:[child];
        if(list.some(t=>typeof t==="string"&&(t.match(/[A-Za-z_]\w*/g)??[]).some(word=>word===name)))return true;
      }else if(hasTypeConflict(child,name))return true;
    }
    return false;
  }
  if(hasTypeConflict(fn,"T"))return ast;
  function isTableField(e:Expression):boolean {
    const base=e.kind==="index"?e.table:e.kind==="property"?e.object:undefined;
    return base?.kind==="identifier"&&base.name==="table"&&!owners.has(base);
  }
  function visit(value:unknown,parent?:Node):void{
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach(child=>visit(child,parent));return;}
    if(parent){
      if(parents.has(value)&&parents.get(value)!==parent)ambiguous.add(value);
      else parents.set(value,parent);
    }
    const n=value as Node;
    if((n.kind==="function-decl"||n.kind==="function-expr")&&n!==fn)return;
    if(n.kind==="return")returns.push(n);
    if(n.kind==="assign"&&n.targets.some(isTableField)||n.kind==="compound-assign"&&isTableField(n.target))tableWrites=true;
    for(const child of Object.values(value))visit(child,typeof n.kind==="string"?n:parent);
  }
  visit(fn);
  if(tableWrites||returns.some(r=>r.values.length!==1))return ast;
  function formal(b:LexicalBinding|null|undefined):LexicalBinding|undefined{
    if(b&&b.declaration===fn&&b.scope===fn.body&&b.declarationIndex!==undefined&&
      !b.writes.length&&!b.captured&&!fn.paramTypes?.[b.declarationIndex])return b;
  }
  function iteratorSource(b:LexicalBinding,name="ipairs"):LexicalBinding|undefined{
    const loop=b.declaration;
    if(loop.kind!=="generic-for"||loop.iterators.length!==1)return;
    const iter=loop.iterators[0]!;
    if(iter.kind!=="call"||iter.open||iter.args.length!==1||iter.callee.kind!=="identifier"||
      iter.callee.name!==name||owners.has(iter.callee)||globalWrites.has(name))return;
    return formal(owners.get(iter.args[0]!));
  }
  function numericKey(e:Expression,output=false):boolean{
    if(e.kind==="literal")return typeof e.value==="number"&&Number.isInteger(e.value)&&e.value>=1;
    if(e.kind==="identifier"){
      const b=owners.get(e);
      return !!b&&!b.writes.length&&(b.declaration.kind==="numeric-for"||
        b.declarationIndex===0&&!!iteratorSource(b));
    }
    const length=(v:Expression)=>v.kind==="unary"&&v.op==="#"&&owners.get(v.argument)===out;
    return output&&e.kind==="binary"&&e.op==="+"&&length(e.left)&&e.right.kind==="literal"&&e.right.value===1;
  }
  function element(e:Expression,depth=0):LexicalBinding|undefined{
    if(depth>8)return;
    if(e.kind==="paren")return element(e.expression,depth+1);
    if(e.kind==="index"&&numericKey(e.key))return formal(owners.get(e.table));
    if(e.kind!=="identifier")return;
    const b=owners.get(e);
    if(!b||b.writes.length||b.captured)return;
    if(b.declarationIndex===1)return iteratorSource(b);
    const d=b.declaration;
    if(d.kind==="local"&&d.names.length===1&&d.values.length===1)return element(d.values[0]!,depth+1);
  }
  type DictResult="same"|"keys"|"values"|"entries"|"inverse"|"mapped"|"membership"|"mapped-membership";
  type Projection={input:LexicalBinding;mapper?:LexicalBinding;optional?:boolean;dictionary?:boolean;dictResult?:DictResult;packKeys?:boolean;pairedValues?:LexicalBinding};
  function iteratorBinding(value:Expression):LexicalBinding|undefined {
    let expr=value;
    for(let depth=0;depth<8;depth++){
      if(expr.kind==="paren"){expr=expr.expression;continue;}
      if(expr.kind!=="identifier")return;
      const b=owners.get(expr),d=b?.declaration;
      if(!b||b.captured||b.writes.length||!d)return;
      if(d.kind==="generic-for")return b;
      if(d.kind!=="local"||d.names.length!==1||d.values.length!==1)return;
      expr=d.values[0]!;
    }
  }
  function dictionaryProjection(key:Expression,value:Expression):Projection|undefined {
    const k=iteratorBinding(key),v=iteratorBinding(value);
    if(k?.declarationIndex===0&&value.kind==="literal"&&value.value===true){
      const input=iteratorSource(k,"pairs");
      if(input)return {input,dictionary:true,dictResult:"membership"};
    }
    if(!k||!v||k.declaration===undefined||k.declaration!==v.declaration)return;
    const original=k.declarationIndex===0&&v.declarationIndex===1;
    const inverted=k.declarationIndex===1&&v.declarationIndex===0;
    if(!original&&!inverted)return;
    const input=iteratorSource(k,"pairs");
    return input?{input,dictionary:true,dictResult:original?"same":"inverse"}:undefined;
  }
  function mappedDictionary(key:Expression,value:Expression):Projection|undefined {
    if(value.kind!=="identifier"||key.kind!=="binary"||key.op!=="or"||key.left.kind!=="identifier")return;
    const mappedValue=owners.get(value),mappedKey=owners.get(key.left);
    const d=mappedValue?.declaration;
    if(!mappedValue||!mappedKey||mappedValue.declarationIndex!==0||mappedKey.declarationIndex!==1||
       mappedValue.writes.length||mappedKey.writes.length||mappedValue.captured||mappedKey.captured||
       mappedKey.declaration!==d||d?.kind!=="local"||d.names.length!==2||d.values.length!==1)return;
    const call=d.values[0]!;
    if(call.kind!=="call"||call.open||call.args.length!==3||call.callee.kind!=="identifier")return;
    const [argValue,argKey,argDictionary]=call.args;
    const same=dictionaryProjection(argKey!,argValue!);
    const mapper=formal(owners.get(call.callee)),input=same?.input;
    if(same?.dictResult!=="same"||!input||!mapper||mapper===input||owners.get(argDictionary!)!==input||
       iteratorBinding(key.right)!==iteratorBinding(argKey!))return;
    return {input,mapper,dictionary:true,dictResult:"mapped"};
  }
  function dictionaryElement(value:Expression):Projection|undefined {
    const b=iteratorBinding(value);
    if(b&&(b.declarationIndex===0||b.declarationIndex===1)){
      const input=iteratorSource(b,"pairs");
      if(input)return {input,dictionary:true,dictResult:b.declarationIndex===0?"keys":"values"};
    }
    if(value.kind!=="table"||value.fields.length!==2||value.fields.some(f=>f.name||f.key))return;
    const identity=dictionaryProjection(value.fields[0]!.value,value.fields[1]!.value);
    if(identity?.dictResult==="same")return {...identity,dictResult:"entries"};
  }

  function guarded(source:LexicalBinding,site:Expression):boolean {
    let child:object=site;
    for(let depth=0;depth<16&&!ambiguous.has(child);depth++){
      const parent=parents.get(child);
      if(!parent)return false;
      if(parent.kind==="if"&&parent.consequent===child&&parent.test.kind==="binary"&&parent.test.op==="~="){
        const {left,right}=parent.test;
        if((owners.get(left)===source&&right.kind==="literal"&&right.value===null)||
           (owners.get(right)===source&&left.kind==="literal"&&left.value===null))return true;
      }
      child=parent;
    }
    return false;
  }
  function mappedMembership(key:Expression,value:Expression):Projection|undefined {
    if(key.kind!=="identifier"||value.kind!=="literal"||value.value!==true)return;
    const b=owners.get(key),decl=b?.declaration;
    if(!b||b.captured||b.writes.length||decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1)return;
    const call=decl.values[0]!;
    if(call.kind!=="call"||call.open||call.args.length!==2)return;
    const k=iteratorBinding(call.args[0]!);
    const input=k?.declarationIndex===0?iteratorSource(k,"pairs"):undefined;
    const mapper=formal(owners.get(call.callee));
    if(!input||!mapper||mapper===input||owners.get(call.args[1]!)!==input||!guarded(b,key))return;
    return {input,mapper,dictionary:true,dictResult:"mapped-membership",optional:true};
  }
  function projection(value:Expression,site:Expression):Projection|undefined {
    const copied=element(value);
    if(copied)return {input:copied};
    const fromDictionary=dictionaryElement(value);
    if(fromDictionary)return fromDictionary;
    let e=value;
    const local=e.kind==="identifier"?owners.get(e):undefined;
    for(let depth=0;depth<8;depth++){
      if(e.kind==="paren"){e=e.expression;continue;}
      if(e.kind!=="identifier")break;
      const b=owners.get(e),d=b?.declaration;
      if(!b||b.writes.length||b.captured||d?.kind!=="local"||d.names.length!==1||d.values.length!==1)return;
      e=d.values[0]!;
    }
    if(e.kind!=="call"||e.open||e.args.length!==3||e.callee.kind!=="identifier"||!numericKey(e.args[1]!))return;
    const mapper=formal(owners.get(e.callee)),input=element(e.args[0]!);
    if(!mapper||!input||input===mapper||owners.get(e.args[2]!)!==input)return;
    return {input,mapper,optional:!!local&&guarded(local,site)};
  }
  function immutableValue(expr:Expression):Expression|undefined {
    for(let depth=0;depth<8;depth++){
      if(expr.kind==="paren"){expr=expr.expression;continue;}
      if(expr.kind!=="identifier"||!owners.has(expr))return expr;
      const b=owners.get(expr),d=b?.declaration;
      if(!b||b.writes.length||b.captured||d?.kind!=="local"||
         d.names.length!==1||d.values.length!==1)return;
      expr=d.values[0]!;
    }
  }
  function varargElement(value:Expression):boolean {
    const item=iteratorBinding(value),loop=item?.declaration;
    if(!item||item.declarationIndex!==1||loop?.kind!=="generic-for"||loop.iterators.length!==1)return false;
    const iter=loop.iterators[0]!;
    if(iter.kind!=="call"||iter.open||iter.args.length!==1)return false;
    const callee=immutableValue(iter.callee),pack=immutableValue(iter.args[0]!);
    if(callee?.kind!=="identifier"||callee.name!=="ipairs"||owners.has(callee)||
       pack?.kind!=="table"||pack.fields.length!==1)return false;
    const field=pack.fields[0]!;
    if(field.name||field.key||field.value.kind!=="vararg")return false;
    // A local holding the pack may only forward it to this iterator. Its
    // contents could otherwise be mutated through an additional alias.
    const arg=iter.args[0]!;
    if(arg===pack)return true;
    const source=owners.get(arg);
    return source?.declaration.kind==="local"&&source.declaration.values[0]===pack&&
      source.reads.length===1&&source.reads[0]?.node===arg;
  }
  function pairedArrayProjection(key:Expression,value:Expression):Projection|undefined {
    if(key.kind!=="index"||value.kind!=="index")return;
    const index=owners.get(key.key),loop=index?.declaration;
    if(!index||index!==owners.get(value.key)||index.captured||index.writes.length||loop?.kind!=="numeric-for")return;
    const first=immutableValue(loop.start),last=immutableValue(loop.stop);
    if(first?.kind!=="literal"||first.value!==1||last?.kind!=="unary"||last.op!=="#"||
       (loop.step!==undefined&&(loop.step.kind!=="literal"||loop.step.value!==1)))return;
    const input=formal(owners.get(key.table)), pairedValues=formal(owners.get(value.table));
    if(!input||!pairedValues||pairedValues===input||owners.get(last.argument)!==input)return;
    return {input,pairedValues,dictionary:true,dictResult:"same"};
  }
  function variadicKeyProjection(key:Expression,value:Expression):Projection|undefined {
    if(!fn.isVararg||value.kind!=="index"||!varargElement(key))return;
    const selected=iteratorBinding(key),lookup=iteratorBinding(value.key);
    const input=formal(owners.get(value.table));
    if(!selected||lookup!==selected||!input)return;
    return {input,dictionary:true,dictResult:"same",packKeys:true};
  }
  let contract:Projection|undefined;
  let copiesPack=false;
  let stores=0;
  const insert=(call:Call,node:Expression):Expression|undefined=>{
    const c=call.callee;
    if(call.open||call.args.length!==2||call.args[0]!==node||c.kind!=="property"||
      c.name!=="insert"||c.object.kind!=="identifier"||c.object.name!=="table"||owners.has(c.object))return;
    if(parents.get(call)?.kind!=="expression-stmt")return;
    return call.args[1];
  };
  for(const ref of out.reads){
    const {node}=ref,p=parents.get(node);
    if(!p||ambiguous.has(node)||owners.get(node)!==out)return ast;
    if(p.kind==="return"&&p.values[0]===node)continue;
    if(p.kind==="unary"&&p.op==="#"&&p.argument===node)continue;
    let value:Expression|undefined,key:Expression|undefined;
    if(p.kind==="call")value=insert(p,node);
    else if(p.kind==="index"&&p.table===node){
      const write=parents.get(p);
      if(write?.kind==="assign"&&write.targets.length===1&&write.targets[0]===p&&write.values.length===1){
        value=write.values[0];
        key=p.key;
      }
    }
    if(value&&(!key||numericKey(key,true))&&fn.isVararg&&varargElement(value)){
      copiesPack=true;
      stores++;
      continue;
    }
    const origin=value&&(key&&!numericKey(key,true)?dictionaryProjection(key,value)??mappedDictionary(key,value)??mappedMembership(key,value)??variadicKeyProjection(key,value)??pairedArrayProjection(key,value):projection(value,node));
    if(!origin||contract&&(contract.input!==origin.input||contract.mapper!==origin.mapper||contract.pairedValues!==origin.pairedValues||
      !!contract.dictionary!==!!origin.dictionary||contract.dictResult!==origin.dictResult||!!contract.packKeys!==!!origin.packKeys))return ast;
    if(!contract)contract=origin;
    else contract.optional&&=origin.optional;
    stores++;
  }
  if(!stores||!contract||fn.isVararg!==(copiesPack||!!contract.packKeys))return ast;
  const {input,mapper,optional,dictionary,dictResult,packKeys,pairedValues}=contract;
  if(returns.some(r=>{
    const result=owners.get(r.values[0]!);
    if(packKeys||pairedValues)return result!==out;
    return result!==out&&(!!mapper||dictionary&&dictResult!=="same"||result!==input);
  }))return ast;
  if(copiesPack&&(dictionary||mapper))return ast;
  if(mapper&&(!dictionary||dictResult==="mapped-membership")&&hasTypeConflict(fn,"U")||
     dictionary&&(hasTypeConflict(fn,"K")||hasTypeConflict(fn,"V"))||
     dictResult==="mapped"&&(hasTypeConflict(fn,"X")||hasTypeConflict(fn,"Y")))return ast;
  const planned=new Map<object,object>(), occupied=new Set([...globals,...bindings.map(b=>b.name)]);
  const params=fn.params.slice();
  function nameFormal(b:LexicalBinding,name:string):void{
    if(!preserveCasing||occupied.has(name)||nativeNames.has(b.name)||globals.has(b.name)||b.captured||
       b.declaration!==fn||b.scope!==fn.body||b.declarationIndex===undefined||
       hasTypeConflict(fn,b.name)||hasTypeConflict(fn,name)||
       !/^(?:value|list|items|data|arg|p|a|b|c|index|total|count|start|stop|limit)\d*$/.test(b.name)||
       [...b.reads,...b.writes].some(r=>r.declarationRoot||owners.get(r.node)!==b))return;
    params[b.declarationIndex]=name;
    occupied.add(name);
    for(const {node} of [...b.reads,...b.writes]) planned.set(node,{...node,name});
  }
  if(pairedValues){nameFormal(input,"keys");nameFormal(pairedValues,"values");}
  else nameFormal(input,dictionary?(dictResult==="membership"||dictResult==="mapped-membership"?"set":"dictionary"):"array");
  if(fn.kind==="function-decl"&&/^(?:slice|splice)$/.test(fn.name)&&!dictionary&&!mapper){
    const loops=new Set<Extract<Statement,{kind:"numeric-for"}>>();
    for(const {node} of input.reads){
      const access=parents.get(node);
      if(access?.kind!=="index"||access.table!==node)continue;
      const i=owners.get(access.key);
      if(i?.declaration.kind==="numeric-for"&&!i.writes.length)loops.add(i.declaration);
    }
    const bound=(value:Expression,op?:"+"|"-")=>{
      if(op){
        if(value.kind!=="binary"||value.op!==op||value.right.kind!=="literal"||value.right.value!==1)return;
        value=value.left;
      }
      return value.kind==="identifier"?owners.get(value):undefined;
    };
    let first:LexicalBinding|null|undefined,last:LexicalBinding|null|undefined;
    if(fn.name==="slice"&&loops.size===1){
      const loop=[...loops][0]!;
      first=bound(loop.start);last=bound(loop.stop);
    }else if(fn.name==="splice"&&loops.size===2&&copiesPack){
      const starts=[...loops].map(loop=>bound(loop.start,"+")).filter(Boolean);
      const stops=[...loops].map(loop=>bound(loop.stop,"-")).filter(Boolean);
      if(starts.length===1&&stops.length===1){first=stops[0];last=starts[0];}
    }
    if(first?.declarationIndex===1&&last?.declarationIndex===2&&first!==last&&first!==input&&last!==input){
      nameFormal(first,"from");nameFormal(last,"to");
    }
  }
  if(planned.size)planned.set(fn.params,params);
  // The collector is fresh, noncaptured, and every use above was proved to
  // construct or return this collection. Rename only its exact lexical uses.
  const collectorName=mapper&&dictResult!=="mapped-membership"?"mapped":"result";
  if(preserveCasing&&!occupied.has(collectorName)&&!nativeNames.has(out.name)&&!globals.has(out.name)&&
     !hasTypeConflict(fn,out.name)&&!hasTypeConflict(fn,collectorName)&&
     /^(?:list|map|items|data|value|output)\d*$/.test(out.name)&&
     out.reads.every(r=>!r.declarationRoot&&owners.get(r.node)===out)){
    planned.set(d.names,[collectorName]);
    for(const {node} of out.reads)planned.set(node,{...node,name:collectorName});
  }
  const paramTypes=fn.paramTypes?.slice()??[];
  paramTypes[input.declarationIndex!]=dictionary?(dictResult==="membership"||dictResult==="mapped-membership"?"{ [T]: any }":"{ [K]: V }"):"{ T }";
  if(pairedValues){
    paramTypes[input.declarationIndex!]="{ K }";
    paramTypes[pairedValues.declarationIndex!]="{ V }";
  }
  if(mapper)paramTypes[mapper.declarationIndex!]=dictionary
    ? dictResult==="mapped-membership"?"(T, { [T]: any }) -> U?":"(value: V, key: K, dictionary: { [K]: V }) -> (Y?, X?)"
    : `(value: T, index: number, array: { T }) -> U${optional?"?":""}`;
  fn.genericParams=dictionary?(dictResult==="membership"?["T"]:dictResult==="mapped-membership"?["T","U"]:dictResult==="mapped"?["K","V","X","Y"]:["K","V"]):mapper?["T","U"]:["T"];
  fn.paramTypes=paramTypes;
  if(copiesPack||packKeys)fn.varargType=packKeys?"K":"T";
  fn.returnType=dictionary
    ? dictResult==="keys"?"{ K }":dictResult==="values"?"{ V }"
      :dictResult==="membership"?"{ [T]: boolean }":dictResult==="mapped-membership"?"{ [U]: boolean }":dictResult==="mapped"?"{ [K | X]: Y }":dictResult==="entries"?"{ [number]: { [number]: K | V } }":dictResult==="inverse"?"{ [V]: K }":"{ [K]: V }"
    :mapper?"{ U }":"{ T }";
  return planned.size?replaceReferences(ast,planned):ast;
}
