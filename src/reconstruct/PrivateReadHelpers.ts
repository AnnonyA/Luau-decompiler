import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression} from "../ast/Ast.js";
import {mapChildExpressions,mapStatementExpressions,rewriteBlocks} from "../ast/AstWalk.js";

const atom=(v:Expression|undefined)=>v?.kind==="literal"&&
  (v.value===null||typeof v.value==="number"||typeof v.value==="boolean"||typeof v.value==="string");
const simple=(v:Expression):Expression=>{
  while(v.kind==="paren")v=v.expression;
  return v;
};
const member=(v:Expression):{base:Expression;key:string}|undefined=>{
  v=simple(v);
  if(v.kind==="property")return {base:v.object,key:v.name};
  if(v.kind==="index"&&v.key.kind==="literal"&&typeof v.key.value==="string")return {base:v.table,key:v.key.value};
};

/** Recover retained no-argument helpers only from identical primitive
 * expressions reading private lexical cells and records. Never add a frame
 * around an externally observable lookup, comparison or call. */
export function restorePrivateReadHelpers(ast:Chunk,lines:ReadonlySet<number>):Chunk{
  if(!lines.size)return ast;
  let present=false;
  rewriteBlocks(ast.body,b=>{present||=b.statements.some(s=>s.kind==="function-decl"&&s.local&&s.line!==undefined&&
      lines.has(s.line)&&!s.params.length&&!s.isVararg&&s.body.statements.length===1);return b;});
  if(!present)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const byRead=new Map<object,LexicalBinding|null>(), byDecl=new Map<object,LexicalBinding[]>();
  for(const bind of bindings){
    const list=byDecl.get(bind.declaration)??[];
    list.push(bind);byDecl.set(bind.declaration,list);
    for(const ref of [...bind.reads,...bind.writes])
      byRead.set(ref.node,byRead.has(ref.node)&&byRead.get(ref.node)!==bind?null:bind);
  }
  const owners=(v:Expression)=>byRead.get(simple(v));
  const parents=new Map<object,object|null>(), pending:Array<[unknown,object|undefined]>=[[ast.body,undefined]];
  let fuel=65_000;
  while(pending.length&&--fuel>0){
    const [value,parent]=pending.pop()!;
    if(!value||typeof value!=="object")continue;
    if(parent)parents.set(value,parents.has(value)&&parents.get(value)!==parent?null:parent);
    for(const child of Object.values(value))if(child&&typeof child==="object")pending.push([child,value]);
  }
  if(fuel<=0)return ast;
  const primitive=new Map<LexicalBinding,boolean>(), records=new Map<LexicalBinding,ReadonlySet<string>|null>();
  function primitiveSlot(b:LexicalBinding):boolean{
    const cached=primitive.get(b);if(cached!==undefined)return cached;
    const d=b.declaration;
    const result=d.kind==="local"&&b.declarationIndex!==undefined&&
      d.values.length===d.names.length&&atom(d.values[b.declarationIndex])&&b.writes.every(ref=>{
        const s=ref.statement;
        return !ref.declarationRoot&&s.kind==="assign"&&s.targets.length===1&&s.values.length===1&&
          s.targets[0]===ref.node&&atom(s.values[0]);
      });
    primitive.set(b,result);return result;
  }
  function record(b:LexicalBinding):ReadonlySet<string>|null{
    if(records.has(b))return records.get(b)!;
    records.set(b,null);
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||d.values[0]?.kind!=="table"||b.writes.length)return null;
    const keys=new Set<string>();
    for(const f of d.values[0].fields){
      const key=f.name??(f.key?.kind==="literal"&&typeof f.key.value==="string"?f.key.value:undefined);
      if(!key||f.list||keys.has(key)||!atom(f.value)||--fuel<0)return null;
      keys.add(key);
    }
    for(const ref of b.reads){
      if(ref.declarationRoot||--fuel<0)return null;
      const parent=parents.get(ref.node) as Expression|null|undefined;
      const m=parent&&member(parent);
      if(!m||simple(m.base)!==ref.node)return null;
      const s=ref.statement;
      if(s.kind==="assign"&&s.targets.includes(parent)){
        if(s.targets.length!==1||s.values.length!==1||!atom(s.values[0]))return null;
        keys.add(m.key);
      }else if(s.kind==="compound-assign"&&s.target===parent)return null;
    }
    records.set(b,keys);return keys;
  }
  function safe(v:Expression,depth=0):boolean{
    if(--fuel<0||depth>16)return false;
    v=simple(v);
    if(atom(v))return true;
    if(v.kind==="identifier"){
      const b=owners(v);return !!b&&primitiveSlot(b);
    }
    const f=member(v);
    if(f){const b=owners(f.base);return !!b&&(record(b)?.has(f.key)??false);}
    if(v.kind==="unary")return v.op==="not"&&safe(v.argument,depth+1);
    if(v.kind==="binary")return ["and","or","==","~="].includes(v.op)&&safe(v.left,depth+1)&&safe(v.right,depth+1);
    return v.kind==="if-expr"&&safe(v.test,depth+1)&&safe(v.consequent,depth+1)&&safe(v.alternate,depth+1)&&
      v.branches.every(b=>safe(b.test,depth+1)&&safe(b.value,depth+1));
  }
  function equal(a:Expression,b:Expression,depth=0):boolean{
    if(--fuel<0||depth>16)return false;
    a=simple(a);b=simple(b);
    const f=member(a),g=member(b);
    if(f||g)return !!f&&!!g&&f.key===g.key&&equal(f.base,g.base,depth+1);
    if(a.kind==="identifier"&&b.kind==="identifier")return !!owners(a)&&owners(a)===owners(b);
    if(a.kind==="literal"&&b.kind==="literal")return Object.is(a.value,b.value);
    if(a.kind==="unary"&&b.kind==="unary")return a.op===b.op&&equal(a.argument,b.argument,depth+1);
    if(a.kind==="binary"&&b.kind==="binary")return a.op===b.op&&equal(a.left,b.left,depth+1)&&equal(a.right,b.right,depth+1);
    return a.kind==="if-expr"&&b.kind==="if-expr"&&a.branches.length===b.branches.length&&
      equal(a.test,b.test,depth+1)&&equal(a.consequent,b.consequent,depth+1)&&equal(a.alternate,b.alternate,depth+1)&&
      a.branches.every((r,i)=>equal(r.test,b.branches[i]!.test,depth+1)&&equal(r.value,b.branches[i]!.value,depth+1));
  }
  const replacement=new Map<object,object>();
  rewriteBlocks(ast.body,b=>{
    const candidates=new Map<string,Expression>();
    for(const s of b.statements){
      if(--fuel<0)break;
      const visit=(v:Expression):Expression=>{
        if(--fuel<0||v.kind==="function-expr")return v;
        if(v.kind==="if-expr"||v.kind==="binary"){
          const found=[...candidates].filter(([,value])=>equal(value,v));
          if(found.length===1){
            replacement.set(v,{kind:"paren",expression:{kind:"call",callee:ident(found[0]![0]),args:[],open:false}} satisfies Expression);
            return v;
          }
        }
        mapChildExpressions(v,visit);return v;
      };
      if(candidates.size)mapStatementExpressions(s,visit);
      for(const declared of byDecl.get(s)??[])candidates.delete(declared.name);
      if(s.kind!=="function-decl"||!s.local||s.params.length||s.isVararg||!s.line||!lines.has(s.line)||
         globals.has(s.name)||s.body.statements.length!==1||candidates.size>=20)continue;
      const declaration=byDecl.get(s)?.find(owner=>owner.scope===b),returned=s.body.statements[0];
      if(!declaration||declaration.writes.length||returned?.kind!=="return"||returned.values.length!==1)continue;
      const value=simple(returned.values[0]!);
      if((value.kind==="if-expr"||value.kind==="binary")&&safe(value))candidates.set(s.name,value);
    }
    return b;
  });
  return fuel>=0&&replacement.size?replaceReferences(ast,replacement):ast;
}
