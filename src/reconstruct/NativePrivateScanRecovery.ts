import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Chunk,type Expression,type Statement} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';
import {numericStateBindings} from './NumericState.js';

type Repeat=Extract<Statement,{kind:'repeat'}>;
type Conditional=Extract<Statement,{kind:'if'}>;
interface Update {owner:LexicalBinding; amount:number}
interface Origin {head:number; read:number; repeat:number; empty:number}
interface Scan {callee:LexicalBinding; state:LexicalBinding; hit:number; empty:number; origin:Origin}
const unparen=(x:Expression):Expression=>{while(x.kind==='paren')x=x.expression;return x;};
const number=(e:Expression|undefined):e is Extract<Expression,{kind:'literal'}>&{value:number}=>
  e?.kind==='literal'&&typeof e.value==='number'&&Number.isFinite(e.value);
function copiedScanLines(module:BytecodeModule):Map<number,Origin>{
  const root=module.prototypes[module.mainProtoId];
  const out=new Map<number,Origin>(), lines=new Map<number,number>();
  if(!root?.lineInfo||root.instructions.length>20000)return out;
  for(const p of module.prototypes)if(p!==root)lines.set(p.lineDefined,(lines.get(p.lineDefined)??0)+1);
  const created=new Map<number,number>();
  for(const [index,i] of root.instructions.entries()){
    const c=root.constants[i.d];
    const id=i.opcode===Op.NEWCLOSURE?root.childProtoIds[i.d]:
      i.opcode===Op.DUPCLOSURE&&c?.kind==='closure'?c.protoId:undefined;
    if(id!==undefined&&!created.has(id))created.set(id,index);
  }
  const allowed=new Set([Op.LENGTH,Op.LOADN,Op.JUMPIFLT,Op.JUMPIFNOTLT,Op.ADDK,Op.GETTABLE,Op.JUMPIFNOTEQ,
    Op.GETUPVAL,Op.SETUPVAL,Op.RETURN,Op.JUMPIFLE,Op.JUMPBACK,Op.JUMPIFNOT]);
  let fuel=130000;
  for(const [id,index] of created){
    const p=module.prototypes[id];
    if(!p?.lineInfo||lines.get(p.lineDefined)!==1||p.numParams!==2||p.numUpvalues!==1||p.isVararg||
       p.instructions.length>30||p.instructions.some(i=>!allowed.has(i.opcode)))continue;
    const len=p.instructions.filter(i=>i.opcode===Op.LENGTH),get=p.instructions.find(i=>i.opcode===Op.GETTABLE),
      back=p.instructions.find(i=>i.opcode===Op.JUMPBACK),writes=p.instructions.filter(i=>i.opcode===Op.SETUPVAL);
    if(len.length!==2||!get||!back||writes.length!==2||!(len[0]!.pc<get.pc&&get.pc<back.pc))continue;
    const cold=writes.filter(i=>i.pc<get.pc||i.pc>back.pc);
    if(cold.length!==1)continue;
    const a=lineAt(p,len[0]!.pc),b=lineAt(p,get.pc),c=lineAt(p,back.pc),n=lineAt(p,cold[0]!.pc);
    if(a===undefined||b===undefined||c===undefined||n===undefined||a===b||b===c)continue;
    for(let j=index+1;j<root.instructions.length;j++){
      if(--fuel<0)return out;
      const first=root.instructions[j]!;
      if(first.opcode!==Op.LENGTH||lineAt(root,first.pc)!==a)continue;
      let read=false;
      for(let k=j+1;k<Math.min(j+24,root.instructions.length);k++){
        const i=root.instructions[k]!;
        if(i.opcode===Op.GETTABLE&&lineAt(root,i.pc)===b)read=true;
        if(i.opcode===Op.JUMPBACK){
          if(read&&lineAt(root,i.pc)===c)out.set(p.lineDefined,{head:a,read:b,repeat:c,empty:n});
          break;
        }
      }
      if(out.has(p.lineDefined))break;
    }
  }
  return out;
}

/** A copied bounded repeat can call its original void helper if the array
 * is a fresh numeric list and both writes target the same numeric REF cell.
 * Unknown receivers, dynamic compare operands and escaped lists stay expanded. */
export function recoverNativePrivateScans(ast:Chunk,module:BytecodeModule,recovered?:Set<string>):Chunk{
  const admitted=copiedScanLines(module);
  if(!admitted.size)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>(),decls=new Map<object,LexicalBinding[]>(),names=new Map<string,number>();
  const ambiguous=new Set<object>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const group=decls.get(b.declaration)??[];group.push(b);decls.set(b.declaration,group);
    for(const r of [...b.reads,...b.writes]){
      const prior=owners.get(r.node);
      if(prior&&prior!==b)ambiguous.add(r.node);
      owners.set(r.node,b);
    }
  }
  const owner=(e:Expression|undefined):LexicalBinding|undefined=>e?.kind==='identifier'&&!ambiguous.has(e)?owners.get(e):undefined;
  let fuel=90000;
  const immutableNumber=(e:Expression,depth=0):boolean=>{
    if(--fuel<0||depth>20)return false;
    e=unparen(e);
    if(number(e))return true;
    if(e.kind==='unary')return e.op==='-'&&immutableNumber(e.argument,depth+1);
    const b=owner(e),d=b?.declaration;
    if(!b||b.writes.length||d?.kind!=='local')return false;
    const v=d.values[b.declarationIndex!];
    return !!v&&immutableNumber(v,depth+1);
  };
  let known:ReadonlySet<LexicalBinding>|undefined;
  const state=()=>known??=numericStateBindings(bindings,owners,immutableNumber,()=>--fuel>=0);
  function store(s:Statement|undefined):Update|undefined {
    if(s?.kind==='compound-assign'&&s.op==='+'){
      const target=owner(s.target), k=unparen(s.value);
      if(target&&number(k))return {owner:target,amount:k.value};
    }else if(s?.kind==='assign'&&s.targets.length===1&&s.values.length===1){
      const target=owner(s.targets[0]),seq=unparen(s.values[0]!);
      if(target&&seq.kind==='binary'&&seq.op==='+'&&owner(seq.left)===target&&number(seq.right))
        return {owner:target,amount:seq.right.value};
    }
  }
  const length=(e:Expression,b:LexicalBinding):boolean=>{
    e=unparen(e);
    return e.kind==='unary'&&e.op==='#'&&owner(e.argument)===b;
  };
  function hasEntries(e:Expression,b:LexicalBinding):boolean{
    e=unparen(e);
    return e.kind==='binary'&&(
      e.op==='>'&&length(e.left,b)&&number(e.right)&&e.right.value===0||
      e.op==='<'&&number(e.left)&&e.left.value===0&&length(e.right,b)
    );
  }
  function scanLoop(decl:Statement|undefined,loop:Statement|undefined,array:LexicalBinding,early:'return'|'break'):
      {index:LexicalBinding; needle:Expression; hit:Update}|undefined {
    if(decl?.kind!=='local'||decl.names.length!==1||decl.values.length!==1||!number(decl.values[0])||
        decl.values[0].value!==0||loop?.kind!=='repeat'||loop.body.statements.length!==2)return;
    const index=decls.get(decl)?.[0],[advance,branch]=loop.body.statements,step=store(advance),last=unparen(loop.test);
    if(!index||index.captured||index.writes.length!==1||step?.owner!==index||step.amount!==1||
       branch?.kind!=='if'||branch.branches.length||branch.alternate||branch.consequent.statements.length!==2||
       last.kind!=='binary'||!(last.op==='<='&&length(last.left,array)&&owner(last.right)===index ||
         last.op==='>='&&owner(last.left)===index&&length(last.right,array)))return;
    const cmp=unparen(branch.test);
    if(cmp.kind!=='binary'||cmp.op!=='==')return;
    const indexed=(e:Expression)=>e.kind==='index'&&owner(e.table)===array&&owner(e.key)===index;
    const needle=indexed(cmp.left)?cmp.right:indexed(cmp.right)?cmp.left:undefined;
    const [write,stop]=branch.consequent.statements,hit=store(write);
    if(!needle||!hit||stop?.kind!==early||stop.kind==='return'&&stop.values.length)return;
    return {index,needle:unparen(needle),hit};
  }
  function target(s:Statement):Scan|undefined{
    if(s.kind!=='function-decl'||!s.local||s.isVararg||s.params.length!==2||
       s.line===undefined||!admitted.has(s.line)||s.body.statements.length!==3||
       names.get(s.name)!==1||globals.has(s.name))return;
    const b=decls.get(s)??[],callee=b.find(x=>x.scope===ast.body),arr=b.find(x=>x.scope===s.body&&x.declarationIndex===0),
      key=b.find(x=>x.scope===s.body&&x.declarationIndex===1),[empty,decl,loop]=s.body.statements;
    if(!callee||callee.writes.length||!arr||arr.writes.length||!key||key.writes.length||empty?.kind!=='if'||
       empty.branches.length||empty.alternate||empty.consequent.statements.length!==2)return;
    const e=unparen(empty.test),[fallback,exit]=empty.consequent.statements;
    if(e.kind!=='unary'||e.op!=='not'||!hasEntries(e.argument,arr)||
       fallback?.kind!=='if'||fallback.branches.length||fallback.alternate||owner(fallback.test)!==key||
       fallback.consequent.statements.length!==1||exit?.kind!=='return'||exit.values.length)return;
    const body=scanLoop(decl,loop,arr,'return'),cold=store(fallback.consequent.statements[0]);
    if(!body||owner(body.needle)!==key||!cold||cold.owner!==body.hit.owner||cold.owner.scope!==ast.body||
        !cold.owner.captured||!state().has(cold.owner))return;
    return {callee,state:cold.owner,hit:body.hit.amount,empty:cold.amount,origin:admitted.get(s.line)!};
  }
  function referencesStay(b:LexicalBinding,root:Statement):boolean{
    const nodes=new Set<object>(), pending:object[]=[root];
    while(pending.length){
      if(--fuel<0||nodes.size>250)return false;
      const x=pending.pop()!;if(nodes.has(x))continue;nodes.add(x);
      for(const v of Object.values(x))if(v&&typeof v==='object')pending.push(v);
    }
    return [...b.reads,...b.writes].every(r=>!ambiguous.has(r.node)&&nodes.has(r.node)&&nodes.has(r.statement));
  }
  function candidate(s:Conditional,t:Scan):Expression|undefined {
    if(s.branches.length||!s.alternate)return;
    const guard=unparen(s.test),inverted=guard.kind==='unary'&&guard.op==='not';
    const test=inverted?unparen(guard.argument):guard;
    const hot=inverted?s.alternate:s.consequent,coldBlock=inverted?s.consequent:s.alternate;
    if(test.kind!=='binary'||hot.statements.length!==2||coldBlock.statements.length!==1)return;
    const lengthExpr=unparen(test.op==='>'?test.left:test.right);
    const arr=lengthExpr.kind==='unary'&&lengthExpr.op==='#'?owner(lengthExpr.argument):undefined;
    const d=arr?.declaration;
    if(!arr||arr.scope!==ast.body||arr.writes.length||arr.captured||d?.kind!=='local'||!hasEntries(test,arr)||
       !referencesStay(arr,s))return;
    const list=d.values[arr.declarationIndex!];
    if(list?.kind!=='table'||list.fields.length>64||list.fields.some(f=>f.key||f.name!==undefined||!number(f.value)))return;
    const [init,repeat]=hot.statements,body=scanLoop(init,repeat,arr,'break'),cold=store(coldBlock.statements[0]);
    if(!body||!number(body.needle)||!cold||cold.owner!==t.state||cold.amount!==t.empty||
       body.hit.owner!==t.state||body.hit.amount!==t.hit||!referencesStay(body.index,s))return;
    return {kind:'call',callee:ident(t.callee.name),args:[ident(arr.name),{kind:'literal',value:body.needle.value}],open:false};
  }
  /** An empty list may have lost its whole hot arm at presentation,
   * but the exact native packet still contains the original literal key.
   * Don't guess an erased argument from the surviving truthy tally. */
  function emptyCall(s:Statement,next:Statement|undefined,t:Scan):Expression|undefined {
    if(s.kind!=='local'||s.names.length!==1||s.values.length!==1)return;
    const binding=decls.get(s)?.[0],len=unparen(s.values[0]!);
    if(!binding||binding.reads.length||binding.writes.length||binding.captured||len.kind!=='unary'||len.op!=='#')return;
    const array=unparen(len.argument),b=owner(array),decl=b?.declaration;
    const expr=array.kind==='table'?array:decl?.kind==='local'?decl.values[b!.declarationIndex!]:undefined;
    if(expr?.kind!=='table'||expr.fields.length!==0||!expr.nativeTableSite)return;
    if(array.kind!=='table'&&(!b||b.scope!==ast.body||b.writes.length||b.captured||b.reads.length!==1||
       b.reads[0]?.node!==array||b.reads[0].statement!==s))return;
    const cold=store(next),site=expr.nativeTableSite,main=module.prototypes[module.mainProtoId]!;
    if(!cold||cold.owner!==t.state||cold.amount!==t.empty||site.ownerProtoId!==main.id)return;
    const at=main.instructions.findIndex(i=>i.pc===site.pc);
    if(at<0)return;
    const [alloc,length,zero,guard]=main.instructions.slice(at,at+4);
    if(alloc?.opcode!==Op.NEWTABLE||alloc.a!==site.register||alloc.b!==0||alloc.aux!==0||
       length?.opcode!==Op.LENGTH||length.b!==alloc.a||zero?.opcode!==Op.LOADN||zero.d!==0||
       !guard||guard.a!==zero.a||guard.aux!==length.a||guard.jumpTarget===undefined||
       !(guard.opcode===Op.JUMPIFNOTLT||guard.opcode===Op.JUMPIFLT)||lineAt(main,length.pc)!==t.origin.head||
       main.instructions.some(i=>i.jumpTarget===length.pc||i.jumpTarget===zero.pc||i.jumpTarget===guard.pc))return;
    const repeat=main.instructions.slice(at+4,at+23).find(i=>i.opcode===Op.JUMPBACK&&lineAt(main,i.pc)===t.origin.repeat);
    if(!repeat||repeat.jumpTarget===undefined)return;
    const get=main.instructions.findIndex((i,k)=>k>at+3&&i.pc<repeat.pc&&i.opcode===Op.GETTABLE&&
       i.b===alloc.a&&lineAt(main,i.pc)===t.origin.read);
    const cmp=main.instructions[get+1];
    if(get<0||cmp?.opcode!==Op.JUMPXEQKB||cmp.a!==main.instructions[get]!.a||cmp.pc>=repeat.pc||
       lineAt(main,cmp.pc)!==t.origin.read||((cmp.aux??0)&0x7fffffff)!==1)return;
    const write=guard.opcode===Op.JUMPIFLT?main.instructions[at+4]:main.instructions.find(i=>i.pc===guard.jumpTarget);
    const k=write&&main.constants[write.c];
    if(write?.opcode!==Op.ADDK||write.a!==write.b||lineAt(main,write.pc)!==t.origin.empty||
       k?.kind!=='number'||k.value!==t.empty||
       (guard.opcode===Op.JUMPIFLT?write.pc>=repeat.pc:write.pc<=repeat.pc))return;
    return {kind:'call',callee:ident(t.callee.name),args:[
      array.kind==='table'?array:ident(b!.name),{kind:'literal',value:true},
    ],open:false};
  }
  const choices:Scan[]=[], replacements=new Map<object,object>(), used=new Set<string>();
  const original=ast.body.statements, omitted=new Set<Statement>();
  for(const [i,s] of original.entries()){
    if(--fuel<0)return ast;
    const def=target(s);
    if(def)choices.push(def);
    if((s.kind!=='if'&&s.kind!=='local')||!choices.length||omitted.has(s))continue;
    const matches:Expression[]=[];
    for(const f of choices){
      if(--fuel<0)return ast;
      const e=s.kind==='if'?candidate(s,f):emptyCall(s,original[i+1],f);
      if(e)matches.push(e);
    }
    if(matches.length===1){
      const call=matches[0]!;
      if(call.kind==='call'&&call.callee.kind==='identifier')used.add(call.callee.name);
      replacements.set(s,{kind:'expression-stmt',expression:call});
      if(s.kind==='local')omitted.add(original[i+1]!);
    }
  }
  if(fuel<0||!replacements.size)return ast;
  for(const f of used)recovered?.add(f);
  const entry=omitted.size?{...ast,body:{...ast.body,statements:original.filter(s=>!omitted.has(s))}}:ast;
  return replaceReferences(entry,replacements);
}
