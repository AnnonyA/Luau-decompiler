import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

type Guard=Extract<Statement,{kind:"if"}>;
type Write=Extract<Statement,{kind:"assign"}>;
const bool=(e:Expression,v:boolean):Expression=>v?e:{kind:"unary",op:"not",argument:e};
const join=(op:"and"|"or",values:Expression[]):Expression=>values.slice(1)
  .reduce<Expression>((left,right)=>({kind:"binary",op,left,right}),values[0]!);

/** Merge copies emitted for exits shared by a certified raw same-line
 * primitive decision. All reads are noncaptured lexical truth tests, and
 * there is a single optional scalar write. Truth-table minimization only
 * removes repeated inert reads, with no new evaluation, type or alias. */
export function factorNativePrimitiveGuards(ast:Chunk):Chunk{
  let marked=false;
  rewriteBlocks(ast.body,b=>{marked||=b.statements.some(s=>s.kind==="if"&&s.nativeInlinePrimitiveGuard);return b;});
  if(!marked)return ast;
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const binding of analyzeBindings(ast.body).bindings)for(const ref of [...binding.reads,...binding.writes]){
    const old=owners.get(ref.node);
    owners.set(ref.node,old===undefined||old===binding?binding:null);
  }
  function compact(root:Guard):Guard|undefined{
    const atoms:Array<{binding:LexicalBinding;expression:Expression}>=[];
    const index=new Map<LexicalBinding,number>();
    const leaves:Array<{value:unknown;write:Write;count:number;preferred:Expression[]}>=[];
    let target:LexicalBinding|undefined,budget=140;
    type Decision=(mask:number)=>number;
    function test(e:Expression):((mask:number)=>boolean)|undefined{
      if(--budget<0)return;
      if(e.kind==="paren")return test(e.expression);
      if(e.kind==="literal")return ()=>e.value!==null&&e.value!==false;
      if(e.kind==="identifier"){
        const binding=owners.get(e);
        if(!binding||binding.captured)return;
        let n=index.get(binding);
        if(n===undefined){
          if(atoms.length>=5)return;
          n=atoms.length;atoms.push({binding,expression:e});index.set(binding,n);
        }
        return mask=>!!(mask&(1<<n!));
      }
      if(e.kind==="unary"&&e.op==="not"){const arg=test(e.argument);return arg&&((mask)=>!arg(mask));}
      if(e.kind==="binary"&&(e.op==="and"||e.op==="or")){
        const l=test(e.left),r=test(e.right);
        return l&&r&&(e.op==="and"?(m)=>l(m)&&r(m):(m)=>l(m)||r(m));
      }
    }
    function value(body:Block,preferred?:Expression):Decision|undefined{
      if(--budget<0)return;
      if(!body.statements.length)return ()=>-1;
      if(body.statements.length!==1)return;
      const s=body.statements[0]!;
      if(s.kind==="if")return decision(s);
      if(s.kind!=="assign"||s.targets.length!==1||s.values.length!==1||s.values[0]?.kind!=="literal")return;
      const binding=owners.get(s.targets[0]!);
      if(!binding||binding.captured||target&&target!==binding)return;
      target=binding;
      const at=leaves.findIndex(l=>Object.is(l.value,s.values[0]!.kind==="literal"?s.values[0]!.value:undefined));
      if(at!==-1){leaves[at]!.count++;if(preferred)leaves[at]!.preferred.push(preferred);return ()=>at;}
      if(leaves.length>=2)return;
      const next=leaves.length;
      leaves.push({value:s.values[0].value,write:s,count:1,preferred:preferred?[preferred]:[]});
      return ()=>next;
    }
    function decision(s:Guard):Decision|undefined{
      const arms:Array<{check:(mask:number)=>boolean;suffix:Decision}>=[];
      for(const a of [{test:s.test,body:s.consequent},...s.branches]){
        const check=test(a.test),suffix=value(a.body,a.test);
        if(!check||!suffix)return;
        arms.push({check,suffix});
      }
      const other=s.alternate?value(s.alternate):()=>-1;
      return other&&(m=>arms.find(a=>a.check(m))?.suffix(m)??other(m));
    }
    const tree=decision(root);
    if(!tree||!target||index.has(target)||leaves.length!==2||!leaves.some(l=>l.count>1)||!atoms.length)return;
    const n=1<<atoms.length,all=(1n<<BigInt(n))-1n,out=Array.from({length:n},(_,m)=>tree(m));
    const pop=(big:bigint)=>{let k=0;for(;big;big&=big-1n)k++;return k;};
    function condition(key:number,masked:bigint):{expression:Expression;cost:number}|undefined{
      let needs=0n,forbid=0n;
      for(let m=0;m<n;m++){
        const bit=1n<<BigInt(m);if(masked&bit)continue;
        if(out[m]===key)needs|=bit;else forbid|=bit;
      }
      if(!needs)return;
      if(!forbid)return {expression:{kind:"literal",value:true},cost:1};
      let best:{expression:Expression;cost:number}|undefined;
      for(const original of leaves[key]!.preferred){
        const testFn=test(original);if(!testFn)continue;
        let hits=0n;
        for(let m=0;m<n;m++)if(testFn(m))hits|=1n<<BigInt(m);
        if(hits&forbid||(hits&needs)!==needs)continue;
        best={expression:original,cost:6};break;
      }
      // Prefer a real surviving alternative predicate over inventing a
      // shorter test based on assumptions from earlier arms.
      if(key>0&&best)return best;
      const terms:Array<{mask:bigint;expressions:Expression[];cost:number;first:number}>=[];
      for(let care=1;care<n;care++)for(let v=care;;v=(v-1)&care){
        let hits=0n;
        for(let m=0;m<n;m++)if((m&care)===v)hits|=1n<<BigInt(m);
        if(!(hits&forbid)&&(hits&needs)){
          const lane=atoms.flatMap((a,k)=>care&(1<<k)?[bool(a.expression,!!(v&(1<<k)))]:[]);
          const first=atoms.findIndex((_,k)=>!!(care&(1<<k)));
          terms.push({mask:hits,expressions:lane,cost:lane.length*2-1,first});
        }
        if(!v)break;
      }
      const selected:Array<{term:Expression;first:number}>=[];
      let cost=0,remain=needs;
      while(remain!==0n&&selected.length<6){
        let most:typeof terms[number]|undefined,profit=0;
        for(const term of terms){
          const p=pop(remain&term.mask)/term.cost;
          if(p>profit){profit=p;most=term;}
        }
        if(!most)return best;
        selected.push({term:join("and",most.expressions),first:most.first});cost+=most.cost+1;
        remain&=all^most.mask;
      }
      if(remain!==0n||!selected.length)return best;
      return best&&best.cost<=cost?best:{expression:join("or",selected.sort((a,b)=>a.first-b.first).map(term=>term.term)),cost};
    }
    const first=condition(0,0n);
    if(!first)return;
    let consumed=0n;for(let m=0;m<n;m++)if(out[m]===0)consumed|=1n<<BigInt(m);
    const second=condition(1,consumed);
    if(!second||first.cost+second.cost>16)return;
    const always=second.expression.kind==="literal"&&second.expression.value===true;
    return {kind:"if",test:first.expression,consequent:block([leaves[0]!.write]),
      branches:always?[]:[{test:second.expression,body:block([leaves[1]!.write])}],
      ...(always?{alternate:block([leaves[1]!.write])}:{})};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements.map(s=>s.kind==="if"&&s.nativeInlinePrimitiveGuard?compact(s)??s:s);
    return rows.every((r,i)=>r===b.statements[i])?b:{...b,statements:rows};
  });
  return body===ast.body?ast:{...ast,body};
}
