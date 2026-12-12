import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Triple=[LexicalBinding,LexicalBinding,LexicalBinding];

/** Name stripped interpolation inputs when both an affine scalar branch
 * and explicit interpolation dispatch agree on all three lexical roles. */
export function recoverInterpolationParameterNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk {
  const {bindings,globals}=bindingEpoch(ast.body);
  const used=new Set([...globals,...bindings.map(b=>b.name)]);
  if(["from","to","ratio"].some(n=>used.has(n)))return ast;
  const byNode=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!byNode.has(node))byNode.set(node,b);
    else if(byNode.get(node)!==b)byNode.set(node,null);
  }
  const types=new Set<string>(), candidates:Fn[]=[];
  function catalog(value:unknown){
    if(!value||typeof value!=="object")return;
    const n=value as Statement;
    if(n.kind==="function-decl"&&n.params.length===3&&!n.isVararg&&/^lerp|^interpolat/i.test(n.name.split(/[.:]/).at(-1)??""))
      candidates.push(n);
    for(const [key,child] of Object.entries(value)){
      if(key==="types"||key==="paramTypes"||key==="returnType"){
        for(const text of Array.isArray(child)?child:[child])if(typeof text==="string")
          for(const word of text.match(/[A-Za-z_]\w*/g)??[])types.add(word);
      }else catalog(child);
    }
  }
  catalog(ast.body);
  if(["from","to","ratio"].some(n=>types.has(n)))return ast;
  for(const fn of candidates){
    function input(value:Expression):LexicalBinding|undefined{
      let e=value;
      for(let i=0;i<8&&e.kind==="paren";i++)e=e.expression;
      const b=e.kind==="identifier"?byNode.get(e):undefined;
      return b?.declaration===fn&&b.scope===fn.body?b:undefined;
    }
    const scalar:Triple[]=[],method:Triple[]=[];
    function check(value:unknown):void{
      if(!value||typeof value!=="object")return;
      const e=value as Expression|Statement;
      if(e.kind==="function-decl"||e.kind==="function-expr")return;
      if(e.kind==="method-call"&&e.name==="Lerp"&&e.args.length===2&&!e.open){
        const from=input(e.object),to=input(e.args[0]!),ratio=input(e.args[1]!);
        if(from&&to&&ratio)method.push([from,to,ratio]);
      }else if(e.kind==="binary"&&e.op==="+"){
        for(const [base,weighted] of [[e.left,e.right],[e.right,e.left]] as const){
          const from=input(base);
          if(!from||weighted.kind!=="binary"||weighted.op!=="*")continue;
          for(const [delta,scale] of [[weighted.left,weighted.right],[weighted.right,weighted.left]] as const){
            const ratio=input(scale);
            if(!ratio||delta.kind!=="binary"||delta.op!=="-"||input(delta.right)!==from)continue;
            const to=input(delta.left);
            if(to)scalar.push([from,to,ratio]);
          }
        }
      }
      for(const child of Object.values(value))check(child);
    }
    check(fn.body);
    const first=scalar[0];
    const exact=(x:Triple)=>first?.every((b,i)=>x[i]===b);
    if(!first||new Set(first).size!==3||!method.length||!scalar.every(exact)||!method.every(exact)||
       first.some(b=>b.declarationIndex===undefined||nativeNames.has(b.name)||types.has(b.name)||
         globals.has(b.name)||b.writes.length||b.reads.some(r=>r.declarationRoot||byNode.get(r.node)!==b)||
         !/^(?:instance|object|p|arg|a|b|c)\d*$/.test(b.name)))continue;
    const names=["from","to","ratio"], params=fn.params.slice();
    const replacements=new Map<object,object>();
    for(const [i,b] of first.entries()){
      params[b.declarationIndex!]=names[i]!;
      for(const {node} of b.reads)replacements.set(node,{...node,name:names[i]!});
    }
    replacements.set(fn.params,params);
    return replaceReferences(ast,replacements);
  }
  return ast;
}
