import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,FunctionDeclaration,FunctionExpression} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Fn=FunctionDeclaration|FunctionExpression;
const ordinal=/^(?:Bad )?(?:Argument|Parameter) #([1-9][0-9]?) \(([A-Za-z_][A-Za-z0-9_]{0,47})\)(?=\s)/i;
function bare(x:Expression):Expression {
  while(x.kind==="paren")x=x.expression;
  return x;
}

/** A static diagnostic can retain an explicit formal label even at g1.
 * Require the written ordinal to match the formal actually checked by the
 * immediately used native type guard. Never rename from prose alone. */
export function recoverNativeAssertedParameterLabels(ast:Chunk,nativeNames:ReadonlySet<string>,
  module:BytecodeModule,raw:BytecodeModule):Chunk {
  const functions=new Set<Fn>(), types=new Set<string>(), walk:unknown[]=[ast.body];
  let fuel=95_000,any=false;
  while(walk.length){
    if(fuel--===0)return ast;
    const n=walk.pop();if(!n||typeof n!=="object")continue;
    const e=n as Expression|Fn;
    if((e.kind==="function-decl"&&!e.name.includes(":")||e.kind==="function-expr")&&e.params.length)functions.add(e);
    if(e.kind==="literal"&&typeof e.value==="string"&&ordinal.test(e.value))any=true;
    for(const [k,x] of Object.entries(n)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(x)?x:[x])if(typeof t==="string")
          for(const word of t.match(/[A-Za-z_]\w*/g)??[])types.add(word);
      }else walk.push(x);
    }
  }
  if(!any)return ast;
  const baseline=analyzeBindings(ast.body),owners=new Map<object,LexicalBinding|null>();
  if(["assert","type","typeof"].some(s=>baseline.globalWrites.has(s))||
    ["getfenv","setfenv","_G"].some(s=>baseline.globals.has(s)))return ast;
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const before=owners.get(node);owners.set(node,before===undefined||before===b?b:null);
  }
  const prototypes=new Map<Fn,Prototype|undefined>();
  const nativeChild=(f:Fn)=>{
    if(prototypes.has(f))return prototypes.get(f);
    const site=f.creationSite, normalized=site&&module.prototypes[site.ownerProtoId],source=site&&raw.prototypes[site.ownerProtoId];
    const p=normalized?.instructions.find(i=>i.pc===site?.pc);
    const at=p&&source?.instructions.find(i=>i.pc===(p.originalPc??p.pc));
    const c=at?.opcode===Opcode.DUPCLOSURE?source?.constants[at.d]:undefined;
    const id=c?.kind==="closure"?c.protoId:at?.opcode===Opcode.NEWCLOSURE?source?.childProtoIds[at.d]:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    const checked=child?.numParams===f.params.length&&child.isVararg===f.isVararg?child:undefined;
    prototypes.set(f,checked);return checked;
  };
  const keep=new Map<LexicalBinding,{label:string,fn:Fn}|null>();
  for(const fn of functions)for(let i=0;i<fn.body.statements.length;i++){
    const st=fn.body.statements[i]!;
    if(st.kind!=="expression-stmt")continue;
    const call=bare(st.expression);
    if(call.kind!=="call"||call.open||call.args.length!==2||!call.evaluation||call.callee.kind!=="identifier")continue;
    if(call.callee.name!=="assert"||owners.has(call.callee)){
      const b=owners.get(call.callee), seed=b?.declaration;
      if(!b||b.scope!==fn.body||b.captured||b.writes.length||b.reads.length!==1||
         b.reads[0]?.node!==call.callee||seed?.kind!=="local"||fn.body.statements[i-2]!==seed||
         seed.definition?.debugName||seed.debugDeclaration||seed.names.length!==1||seed.values.length!==1)continue;
      const root=seed.values[0]!;
      if(root.kind!=="identifier"||root.name!=="assert"||owners.has(root))continue;
    }
    const msg=call.args[1]!;
    if(msg.kind!=="literal"||typeof msg.value!=="string")continue;
    const match=ordinal.exec(msg.value);
    if(!match)continue;
    const slot=Number(match[1])-1, label=match[2]!;
    if(!isValidIdentifier(label)||types.has(label)||baseline.globals.has(label))continue;
    let guard=bare(call.args[0]!);
    if(guard.kind==="identifier"){
      const check=owners.get(guard),prev=fn.body.statements[i-1];
      if(!check||check.scope!==fn.body)continue;
      if(prev?.kind==="assign"&&prev.targets.length===1&&prev.values.length===1&&owners.get(prev.targets[0]!)===check)
        guard=bare(prev.values[0]!);
      else if(prev===check.declaration&&prev?.kind==="local"&&prev.names.length===1&&prev.values.length===1)
        guard=bare(prev.values[0]!);
      else continue;
    }
    if(guard.kind!=="binary"||guard.op!=="==")continue;
    const [lhs,rhs]=[bare(guard.left),bare(guard.right)];
    const inspect=lhs.kind==="call"?lhs:rhs, tag=inspect===lhs?rhs:lhs;
    if(tag.kind!=="literal"||typeof tag.value!=="string"||
      !["number","string","boolean","function","table","thread","buffer","userdata"].includes(tag.value)||
      inspect.kind!=="call"||inspect.open||inspect.args.length!==1||!inspect.evaluation||
      inspect.evaluation.ownerProtoId!==call.evaluation.ownerProtoId||inspect.evaluation.pc>=call.evaluation.pc||
      inspect.callee.kind!=="identifier"||!["type","typeof"].includes(inspect.callee.name)||owners.has(inspect.callee))continue;
    const param=owners.get(bare(inspect.args[0]!));
    if(!param||param.declaration!==fn||param.scope!==fn.body||param.declarationIndex!==slot||param.writes.length||
      !/^(?:[a-z]|arg|value|number|string)\d*$/.test(param.name)||
      types.has(param.name)||baseline.globals.has(param.name)||param.name===label||
      param.reads.some(r=>r.declarationRoot||owners.get(r.node)!==param))continue;
    const proto=nativeChild(fn);
    if(proto){
      const first=proto.instructions[0],entry=first?.opcode===Opcode.PREPVARARGS?first.pc+first.width:0;
      // The pinned VM's canonical modern variadic form opens authored
      // formal ranges after PREPVARARGS. A stale pre-entry range cannot
      // override a label linked to the actual checked formal.
      const exactEntry=raw.version>=14&&proto.isVararg&&first?.pc===0&&first.opcode===Opcode.PREPVARARGS;
      const active=proto.locals.filter(l=>l.register===slot&&(exactEntry?l.startPc===entry:l.startPc<=entry)&&entry<l.endPc);
      if(active.length>1||active.length===1&&active[0]!.name!==label)continue;
    }else if(nativeNames.has(param.name)||nativeNames.has(label))continue;
    const old=keep.get(param);
    keep.set(param,old===undefined||old?.label===label?{label,fn}:null);
  }
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const same=()=>{
    const next=analyzeBindings(ast.body);
    return next.globals.size===baseline.globals.size&&[...baseline.globals].every(g=>next.globals.has(g))&&
      next.globalWrites.size===baseline.globalWrites.size&&[...baseline.globalWrites].every(g=>next.globalWrites.has(g))&&
      next.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=next.bindings[i]!;
        return a.scope===b.scope&&a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.captured===b.captured&&
          a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,j)=>key(r)===key(b.reads[j]!))&&a.writes.every((r,j)=>key(r)===key(b.writes[j]!));
      });
  };
  let attempts=32;
  for(const [param,proof] of keep){
    if(!proof||attempts--<=0)continue;
    const rename=(x:string)=>{proof.fn.params[param.declarationIndex!]=x;for(const r of param.reads)r.node.name=x;};
    rename(proof.label);
    if(!same())rename(param.name);
  }
  return ast;
}
