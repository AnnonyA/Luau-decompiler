import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";

function startCall(s:Statement|undefined) {
  const e=s?.kind==="local" && s.names.length===1 && s.values.length===1 ? s.values[0] : undefined;
  return e?.kind==="call"?e.evaluation:undefined;
}
function terminal(s:readonly Statement[]):boolean {
  return s.at(-1)?.kind==="return";
}
type Candidate={body:Block; index:number; branch:Extract<Statement,{kind:"if"}>; suffix:Statement[]; middle:Statement[]};

/** CFG structuring can copy an entire terminal region into an earlier arm.
 * Restore the shared tail only when identical native call provenance and
 * binding-aware equivalence prove both terminal regions are the same. */
export function recoverNativeTerminalTails(ast:Chunk):void {
  const candidates:Candidate[]=[];
  const pending:unknown[]=[ast.body]; let budget=100000;
  while(pending.length&&budget-->0&&candidates.length<24){
    const node=pending.pop();
    if(!node||typeof node!=="object")continue;
    const body=node as Block;
    if(body.kind==="block"&&body.statements.length>=4&&terminal(body.statements)){
      const statements=body.statements;
      for(const [index,s] of statements.entries()){
        if(s.kind!=="if"||s.branches.length||s.alternate)continue;
        const left=s.consequent.statements, n=left.length;
        if(n<2||n>8||n>=statements.length-index-1||!terminal(left))continue;
        const suffix=statements.slice(-n), a=startCall(left[0]), b=startCall(suffix[0]);
        if(a&&b&&a.ownerProtoId===b.ownerProtoId&&a.pc===b.pc){
          candidates.push({body,index,branch:s,suffix,middle:statements.slice(index+1,-n)});
          break;
        }
      }
    }
    for(const child of Object.values(node))pending.push(child);
  }
  if(!candidates.length)return;
  const {bindings}=analyzeBindings(ast.body);
  const references=new Map<object,LexicalBinding>(), ids=new Map<LexicalBinding,number>();
  const owners=new Map<object,LexicalBinding[]>();
  for(const [index,b] of bindings.entries()){
    ids.set(b,index);
    const existing=owners.get(b.declaration);
    if(existing)existing.push(b);else owners.set(b.declaration,[b]);
    for(const r of [...b.reads,...b.writes])references.set(r.node,b);
  }
  const skip=new Set(["definition","slotDefinitions","debugDeclaration","comparisonSite","nativeReturn",
    "nativeTableSite","templateKeys","nativeSourceLine","types","nativeNumberTestSite","nativeNumericThresholdSite"]);
  const noShape=new Set(["function-decl","function-expr","numeric-for","generic-for","while","repeat","do","break","continue"]);
  const key=(stmts:Statement[])=>{
    const owned=new Map<LexicalBinding,number>(); let invalid=false,count=0;
    const token=(b:LexicalBinding)=>owned.has(b)?["local",owned.get(b)]:["outer",ids.get(b)];
    const encode=(node:unknown):unknown=>{
      if(++count>1200){invalid=true;return null;}
      if(typeof node==="number")return ["number",Object.is(node,-0)?"-0":String(node)];
      if(!node||typeof node!=="object")return node;
      if(Array.isArray(node))return node.map(encode);
      const t=node as Statement|Expression;
      if(noShape.has(t.kind)){invalid=true;return null;}
      if(t.kind==="identifier"){
        const ref=references.get(node);
        return ref?token(ref):["global",t.name];
      }
      if(t.kind==="local"){
        const locals=owners.get(node);
        if(!locals||locals.length!==t.names.length||t.types?.some(Boolean)){invalid=true;return null;}
        for(const b of locals)owned.set(b,owned.size);
      }
      return Object.keys(node).sort().flatMap(k=>{
        if(skip.has(k))return [];
        if(k==="names"&&t.kind==="local")return [[k,(owners.get(node)??[]).map(token)]];
        return [[k,encode((node as Record<string,unknown>)[k])]];
      });
    };
    const value=JSON.stringify(encode(stmts));
    return invalid?undefined:value;
  };
  // Only expressions between the new and old declaration can resolve
  // differently. Refuse any ambiguous read, write, or declaration here.
  const mentions=(name:string,...nodes:unknown[])=>{
    let budget=2400;
    while(nodes.length){
      if(--budget<=0)return true;
      const value=nodes.pop();
      if(!value||typeof value!=="object")continue;
      const n=value as {kind?:string;name?:string;names?:string[]};
      if(n.kind==="identifier" && n.name===name || n.kind==="function-decl" &&
         n.name?.split(/[.:]/)[0]===name || n.kind==="local"&&n.names?.includes(name))return true;
      for(const [k,v] of Object.entries(value)){
        if((k==="types"||k==="paramTypes"||k==="returnType"||k==="varargType")&&v!==undefined)return true;
        nodes.push(v);
      }
    }
    return false;
  };
  for(const {body,index,branch,suffix,middle} of candidates){
    if(body.statements[index]!==branch||!middle.length||middle.length>48)continue;
    const x=key(branch.consequent.statements);
    if(!x||x!==key(suffix))continue;
    const before:Statement[]=[], after:Statement[]=[];
    let suitable=true;
    for(const [position,s] of middle.entries()){
      if(s.kind==="function-decl" && s.local){suitable=false;break;}
      if(s.kind!=="local"){after.push(s);continue;}
      const name=s.names[0];
      // Keep the original local lifetime through the shared tail. Hoist
      // only an unambiguous cell, including its initializer's old
      // lexical scope. The actual initialization stays on the old path.
      if(s.names.length!==1||s.values.length>1||!name||before.length>=2||
         owners.get(s)?.[0]?.scope!==body||
         mentions(name,branch.test,middle.slice(0,position),s.values)){
        suitable=false;break;
      }
      before.push({kind:"local",names:[name],values:[],types:s.types});
      if(s.values.length)after.push({kind:"assign",targets:[ident(name)],values:s.values});
    }
    if(!suitable||!after.length)continue;
    body.statements.splice(index,1+middle.length,...before,{
      kind:"if",test:{kind:"unary",op:"not",argument:branch.test},consequent:block(after),branches:[],
    });
  }
}
