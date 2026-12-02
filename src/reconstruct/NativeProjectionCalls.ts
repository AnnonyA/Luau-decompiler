import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {mapChildExpressions,mapStatementExpressions} from "../ast/AstWalk.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Call=Extract<Expression,{kind:"call"}>;
type Literal=null|boolean|string|number;
type Input={kind:"constant";value:Literal}|{kind:"field";key:string}|{kind:"parameter"};
const unparen=(e:Expression):Expression=>e.kind==="paren"?unparen(e.expression):e;
function field(e:Expression){
  e=unparen(e);
  if(e.kind==="property")return {target:unparen(e.object),key:e.name};
  if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")
    return {target:unparen(e.table),key:e.key.value};
}
function nativePath(p:Prototype,op:DecodedInstruction){
  const c=p.constants[op.constantIndex??-1];
  return op.opcode===Opcode.GETIMPORT&&c?.kind==="import"?c.path:undefined;
}
function sourcePath(e:Expression):string[]|undefined{
  if(e.kind==="identifier")return [e.name];
  if(e.kind!=="property")return;
  const parent=sourcePath(e.object);
  return parent?[...parent,e.name]:undefined;
}
function matchesPath(a:readonly string[],b:readonly string[]){
  return a.length===b.length&&a.every((x,i)=>x===b[i]);
}
function literal(p:Prototype,op:DecodedInstruction):{value:Literal}|undefined{
  if(op.opcode===Opcode.LOADNIL)return {value:null};
  if(op.opcode===Opcode.LOADN)return {value:op.d};
  if(op.opcode===Opcode.LOADB&&op.c===0)return {value:op.b!==0};
  if(op.opcode!==Opcode.LOADK&&op.opcode!==Opcode.LOADKX)return;
  const c=p.constants[op.constantIndex??-1];
  if(c?.kind==="number"||c?.kind==="boolean"||c?.kind==="string")return {value:c.value};
  if(c?.kind==="nil")return {value:null};
}
const key=(p:Prototype,op:DecodedInstruction)=>{
  const c=p.constants[op.constantIndex??-1];
  if(op.opcode===Opcode.GETTABLEKS&&c?.kind==="string")return c.value;
};

/** Recognize a bounded, exact one-argument compiler-expanded projection
 * wrapper. Match the original callee resolution, argument slots, projection
 * order, method-effect footprint and physical source lines. Do not guess
 * which original object produced a set of constant-folded fields. */
export function recoverNativeProjectionCalls(ast:Chunk,mod:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const no={ast,requiresOptimization2:false};
  const main=mod.prototypes[mod.mainProtoId],raw=main&&normalizationSource(main);
  if(!main||!raw?.lineInfo||raw.feedback.length||raw.maxStackSize>95||raw.instructions.length>20_000||
     !ast.body.statements.some(s=>s.kind==="function-decl"&&s.local&&s.params.length===1&&!s.isVararg))return no;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globals.has("getfenv")||globals.has("setfenv")||rewriteRegisterCount(bindings.filter(b=>b.depth===0),ast.body)>106)
    return no;
  const names=new Map<object,LexicalBinding>(),byDeclaration=new Map<Statement,LexicalBinding>();
  const ambiguous=new Set<object>();
  for(const binding of bindings){
    const d=binding.declaration;
    if(d.kind==="function-decl"&&binding.scope===ast.body)byDeclaration.set(d,binding);
    for(const {node} of binding.reads){
      if(names.has(node)&&names.get(node)!==binding)ambiguous.add(node);
      names.set(node,binding);
    }
  }
  const positions=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
  const mapped=new Map(main.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const duplicated=new Set<number>(),seen=new Set<number>();
  for(const q of mapped.values()){if(seen.has(q))duplicated.add(q);seen.add(q);}
  const jumps=new Set(raw.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
  type Helper={name:string;line:number;prefix:readonly string[];args:Input[]};
  function helper(s:Extract<Statement,{kind:"function-decl"}>):Helper|undefined{
    const b=byDeclaration.get(s),sid=s.creationSite,child=s.closureIdentity?.childProtoId;
    if(!b||b.writes.length||globals.has(b.name)||!s.local||s.isVararg||s.params.length!==1||
       sid?.ownerProtoId!==main!.id||child===undefined||s.closureIdentity?.captureCount!==0)return;
    const proto=mod.prototypes[child];if(!proto)return;
    const p=normalizationSource(proto),ops=p.instructions;
    if(!p.lineInfo||p.numUpvalues||p.numParams!==1||p.isVararg||p.feedback.length||p.maxStackSize>10||
       p.debugName!==s.name||ops.length<5||ops.length>9)return;
    const getter=ops[0]!,call=ops.at(-2)!,ret=ops.at(-1)!,line=lineAt(p,call.pc),path=nativePath(p,getter);
    if(!line||!path||globalWrites.has(path[0]!)||call.opcode!==Opcode.CALL||ret.opcode!==Opcode.RETURN||
       call.a!==getter.a||call.b!==ops.length-2||call.c!==0||ret.a!==call.a||ret.b!==0||
       ops.some(i=>lineAt(p,i.pc)!==line||i.jumpTarget!==undefined))return;
    const args:Input[]=[];
    for(const o of ops.slice(1,-2)){
      if(o.a!==call.a+1+args.length)return;
      const k=key(p,o),v=literal(p,o);
      if(k!==undefined&&o.b===0)args.push({kind:"field",key:k});
      else if(v)args.push({kind:"constant",value:v.value});
      else if(o.opcode===Opcode.MOVE&&o.b===0)args.push({kind:"parameter"});
      else return;
    }
    if(args.filter(a=>a.kind==="field").length<2)return;
    const r=s.body.statements[0],actual=r?.kind==="return"&&r.values.length===1?unparen(r.values[0]!):undefined;
    if(s.body.statements.length!==1||actual?.kind!=="call"||actual.args.length!==args.length||
       !matchesPath(sourcePath(actual.callee)??[],path))return;
    // A formatter can change spelling between bare and bracket fields;
    // require the body still reads the exact declared formal.
    if(args.some((arg,i)=>{
      const a=unparen(actual.args[i]!);
      if(arg.kind==="constant")return a.kind!=="literal"||!Object.is(a.value,arg.value);
      const f=arg.kind==="field"?field(a):undefined;
      const value=arg.kind==="field"?f?.target:a;
      return arg.kind==="field"&&f?.key!==arg.key||value?.kind!=="identifier"||value.name!==s.params[0];
    }))return;
    return {name:s.name,line,prefix:path,args};
  }
  function candidate(h:Helper,expr:Call):Expression|undefined{
    const ev=expr.evaluation,pc=ev&&mapped.get(ev.pc),end=pc===undefined?undefined:positions.get(pc);
    if(!ev||ev.ownerProtoId!==main!.id||end===undefined||pc===undefined||duplicated.has(pc)||
       expr.args.length!==h.args.length||!matchesPath(sourcePath(expr.callee)??[],h.prefix))return;
    const ops=raw!.instructions,call=ops[end]!,start=end-h.args.length-1,getter=ops[start];
    if(call.opcode!==Opcode.CALL||call.c!==2||call.b!==h.args.length+1||!getter||getter.a!==call.a||
       !matchesPath(nativePath(raw!,getter)??[],h.prefix))return;
    if(ops.slice(start,end+1).some(q=>lineAt(raw!,q.pc)!==h.line||jumps.has(q.pc)))return;
    let sourceRegister:number|undefined,source:Expression|undefined,owner:LexicalBinding|undefined;
    for(const [i,arg] of h.args.entries()){
      const o=ops[start+i+1]!,a=unparen(expr.args[i]!);
      if(o.a!==call.a+1+i)return;
      if(arg.kind==="constant"){
        const v=literal(raw!,o);
        if(!v||a.kind!=="literal"||!Object.is(v.value,arg.value)||!Object.is(a.value,arg.value))return;
        continue;
      }
      const f=arg.kind==="field"?field(a):undefined;
      const value=arg.kind==="field"?f?.target:a;
      if(value?.kind!=="identifier"||ambiguous.has(value))return;
      const binding=names.get(value);
      if(!binding||binding.captured||binding.scope!==ast.body||owner&&owner!==binding||
         sourceRegister!==undefined&&sourceRegister!==o.b||o.b>=call.a)return;
      if(arg.kind==="field"){
        if(f?.key!==arg.key||key(raw!,o)!==arg.key)return;
      }else if(o.opcode!==Opcode.MOVE)return;
      sourceRegister=o.b;source=value;owner=binding;
    }
    return source;
  }
  const available=new Map<string,Helper>(),edits=new Map<object,object>();
  for(const statement of ast.body.statements){
    const observe=(e:Expression):Expression=>{
      if(e.kind==="function-expr")return e;
      if(e.kind==="call"){
        const matching=[...available.values()].flatMap(h=>{const match=candidate(h,e);return match?[{h,match}]:[];});
        if(matching.length===1){
          const h=matching[0]!;
          edits.set(e,{...e,callee:ident(h.h.name),args:[h.match],preserveBoundary:undefined} satisfies Expression);
          return e;
        }
      }
      mapChildExpressions(e,observe);
      return e;
    };
    if(available.size)mapStatementExpressions(statement,observe);
    if(statement.kind==="function-decl"&&statement.local){
      available.delete(statement.name);
      const h=helper(statement);if(h&&available.size<12)available.set(h.name,h);
    }else if(statement.kind==="local")for(const n of statement.names)available.delete(n);
  }
  if(edits.size<2)return no;
  return {ast:replaceReferences(ast,edits),requiresOptimization2:true};
}
