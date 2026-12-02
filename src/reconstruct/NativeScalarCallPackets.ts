import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

type Call=Extract<Expression,{kind:"call"}>;
type Local=Extract<Statement,{kind:"local"}>;
// Direct forms subject to native compiler special dispatch or import folding.
const specialGlobals=new Set(["assert","type","typeof","rawset","rawget","rawequal","rawlen",
  "unpack","select","getmetatable","setmetatable","tonumber","tostring","require","getfenv","setfenv"]);
const unparen=(e:Expression):Expression=>e.kind==="paren"?unparen(e.expression):e;
const calls=(e:Expression|undefined):Call|undefined=>{
  if(!e)return;
  const x=unparen(e);
  return x.kind==="call"?x:undefined;
};
const onlyValue=(s:Statement)=>
  s.kind==="local"&&s.names.length===1&&s.values.length===1?s.values[0]:
  s.kind==="expression-stmt"?s.expression:undefined;

/** Merge only an intact native ordered argument packet for a caller of
 * one-result reconstructed wrappers. The original callee snapshot stays
 * first, every staged operand keeps its own native evaluation position,
 * and the wrapper's single formal still consumes one result. */
export function recoverNativeScalarCallPackets(ast:Chunk):Chunk{
  const {bindings,globals}=analyzeBindings(ast.body);
  const definitions=new Map<Statement,LexicalBinding>(),references=new Map<object,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)definitions.set(b.declaration,b);
    for(const r of b.reads)references.set(r.node,references.has(r.node)?null:b);
  }
  const body=rewriteBlocks(ast.body,b=>{
    const edits=new Map<object,object>(),removed=new Set<Statement>(),occupied=new Set<Statement>();
    const rows=b.statements;
    for(let i=1;i<rows.length;i++){
      const outer=calls(onlyValue(rows[i]!)),site=outer?.evaluation;
      if(!outer||!site||outer.callee.kind!=="identifier"||outer.nativeScalarWrapper||
         outer.args.length<2||outer.args.length>8||site.operandPcs.length!==outer.args.length+1)continue;
      let at=i-1,ok=true,used=false;
      const staged:Local[]=[],changes:Array<[object,object]>=[];
      const visit=(read:Expression,pc:number|undefined):Local|undefined=>{
        if(pc===undefined||read.kind!=="identifier"||at<0)return;
        const s=rows[at]!,own=definitions.get(s);
        if(s.kind!=="local"||s.values.length!==1||!own||own.scope!==b||own.captured||own.writes.length||
           own.reads.length!==1||own.reads[0]!.node!==read||references.get(read)!==own)return;
        const definition=s.definition,origin=calls(s.values[0])?.evaluation;
        if(!definition||definition.prototypeId!==site.ownerProtoId||definition.pc!==pc&&
           (origin?.ownerProtoId!==site.ownerProtoId||origin.pc!==pc))return;
        at--;staged.push(s);return s;
      };
      for(let q=outer.args.length-1;q>=0;q--){
        const arg=unparen(outer.args[q]!);
        let wrapper=calls(arg);
        if(!wrapper&&arg.kind==="identifier"){
          const src=visit(arg,site.operandPcs[q+1]);
          if(!src){ok=false;break;}
          wrapper=calls(src.values[0]);
          if(!wrapper||!wrapper.nativeScalarWrapper){ok=false;break;}
          // A fixed trusted wrapper always produces exactly one. Do not
          // remove parentheses from any other callable or open pack.
          changes.push([arg,wrapper]);
        }
        if(!wrapper?.nativeScalarWrapper||wrapper.args.length!==1||
           wrapper.evaluation?.ownerProtoId!==site.ownerProtoId||
           wrapper.evaluation.pc!==site.operandPcs[q+1]){ok=false;break;}
        const inner=unparen(wrapper.args[0]!);
        if(inner.kind==="identifier"){
          const producer=visit(inner,wrapper.evaluation.operandPcs[0]);
          if(!producer){ok=false;break;}
          const p=calls(producer.values[0]);
          if(!p||p.open){ok=false;break;}
          changes.push([inner,{kind:"paren",expression:p} satisfies Expression]);
        }else if(inner.kind!=="literal"&&!calls(inner)){ok=false;break;}
        used=true;
      }
      if(!ok||!used||!staged.length)continue;
      const callee=visit(outer.callee,site.operandPcs[0]);
      const rawCallee=callee?.values[0];
      if(rawCallee?.kind!=="identifier"||!globals.has(rawCallee.name)||references.has(rawCallee)||
         specialGlobals.has(rawCallee.name)||[rows[i]!,...staged].some(s=>occupied.has(s)))continue;
      changes.push([outer.callee,rawCallee]);
      for(const [from,to] of changes)edits.set(from,to);
      occupied.add(rows[i]!);
      for(const s of staged){removed.add(s);occupied.add(s);}

    }
    if(!removed.size)return b;
    // Replacements can contain another independently certified replaced
    // operand. Walk replacements at most a bounded number of nesting levels.
    let expanded=new Map(edits);
    for(let i=0;i<2;i++)expanded=new Map([...expanded].map(([k,v])=>[k,replaceReferences(v,edits)]));
    return {...b,statements:replaceReferences(rows.filter(s=>!removed.has(s)),expanded)};
  });
  return body===ast.body?ast:{...ast,body};
}
