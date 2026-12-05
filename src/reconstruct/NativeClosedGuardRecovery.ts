import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Chunk,type Expression,type Statement} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';

interface Anchor {name:string; fallback:boolean}
function copiedGuardAnchors(module:BytecodeModule):Map<number,Anchor> {
  const parent=module.prototypes[module.mainProtoId];
  const result=new Map<number,Anchor>(), lines=new Map<number,number>();
  if(!parent?.lineInfo || parent.instructions.length>20000)return result;
  for(const p of module.prototypes)if(p!==parent)lines.set(p.lineDefined,(lines.get(p.lineDefined)??0)+1);
  const created=new Map<number,number>();
  for(const [i,ins] of parent.instructions.entries()){
    const k=parent.constants[ins.d];
    const id=ins.opcode===Op.NEWCLOSURE?parent.childProtoIds[ins.d]:
      ins.opcode===Op.DUPCLOSURE&&k?.kind==='closure'?k.protoId:undefined;
    if(id!==undefined&&!created.has(id))created.set(id,i);
  }
  const safe=new Set([Op.GETUPVAL,Op.JUMPIFNOT,Op.GETTABLEKS,Op.LOADB,Op.RETURN]);
  let budget=180000;
  for(const [id,after] of created){
    const p=module.prototypes[id];
    if(!p?.lineInfo||p.numParams||p.isVararg||p.numUpvalues!==2||lines.get(p.lineDefined)!==1||
        p.instructions.length>10||p.instructions.some(x=>!safe.has(x.opcode)))continue;
    const guards=p.instructions.filter(x=>x.opcode===Op.JUMPIFNOT), reads=p.instructions.filter(x=>x.opcode===Op.GETTABLEKS),
      fallbacks=p.instructions.filter(x=>x.opcode===Op.LOADB), ends=p.instructions.filter(x=>x.opcode===Op.RETURN);
    if(guards.length!==1||reads.length!==1||fallbacks.length!==1||ends.length!==2||ends.some(x=>x.b!==2))continue;
    const g=guards[0]!,r=reads[0]!,b=fallbacks[0]!,k=p.constants[r.aux!];
    const a=lineAt(p,g.pc),f=lineAt(p,r.pc),z=lineAt(p,b.pc);
    if(k?.kind!=='string'||a===undefined||f===undefined||z===undefined||a===f||f===z||
        g.jumpTarget!==b.pc||!(g.pc<r.pc&&r.pc<b.pc))continue;
    for(let i=after+1;i<parent.instructions.length;i++){
      if(--budget<0)return result;
      const first=parent.instructions[i]!;
      if(first.opcode!==Op.JUMPIFNOT||lineAt(parent,first.pc)!==a)continue;
      let copied=false;
      for(let j=i+1;j<Math.min(i+9,parent.instructions.length);j++){
        const ins=parent.instructions[j]!;
        const key=parent.constants[ins.aux!];
        if(ins.pc===first.jumpTarget){
          if(copied&&ins.opcode===Op.LOADB&&ins.b===b.b&&lineAt(parent,ins.pc)===z)
            result.set(p.lineDefined,{name:k.value,fallback:b.b===1});
          break;
        }
        if(ins.opcode===Op.GETTABLEKS&&lineAt(parent,ins.pc)===f&&key?.kind==='string'&&key.value===k.value)copied=true;
      }
      if(result.has(p.lineDefined))break;
    }
  }
  return result;
}

const unparen=(e:Expression):Expression=>{while(e.kind==='paren')e=e.expression;return e;};
const primitive=(e:Expression|undefined):boolean=>e?.kind==='literal'&&(e.value===null||
  typeof e.value==='boolean'||typeof e.value==='number'||typeof e.value==='string');

interface Guard {
  condition:LexicalBinding; table:LexicalBinding; field:string; fallback:boolean; fn:LexicalBinding;
}
/** Restore a no-arg property-or-boolean guard only for a private table and
 * a boolean lexical cell. Never add a helper capture to another activation;
 * table/metamethod and unbound state are deliberately unproved. */
export function recoverNativeClosedGuards(ast:Chunk,module:BytecodeModule,recovered?:Set<string>):Chunk {
  const evidence=copiedGuardAnchors(module);
  if(!evidence.size)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>(), names=new Map<string,number>(), byDecl=new Map<object,LexicalBinding[]>();
  for(const b of bindings){
    for(const r of [...b.reads,...b.writes])owners.set(r.node,b);
    names.set(b.name,(names.get(b.name)??0)+1);
    const list=byDecl.get(b.declaration)??[];
    list.push(b);byDecl.set(b.declaration,list);
  }
  const parents=new Map<object,object>(), nodes:object[]=[ast.body], seen=new Set<object>();
  let budget=100000;
  while(nodes.length){
    if(--budget<0)return ast;
    const p=nodes.pop()!;
    if(seen.has(p))continue;
    seen.add(p);
    for(const [key,child] of Object.entries(p)){
      if(!child||typeof child!=='object'||['definition','slotDefinitions','debugDeclaration','creationSite',
        'closureIdentity','comparisonSite','evaluation'].includes(key))continue;
      if((child as Expression).kind==='identifier'&&parents.has(child)&&parents.get(child)!==p)return ast;
      parents.set(child,p);nodes.push(child);
    }
  }
  const rooted=(b:LexicalBinding):boolean=>b.depth===0&&b.scope===ast.body;
  function booleanCell(b:LexicalBinding|undefined):b is LexicalBinding {
    const d=b?.declaration;
    if(!b||!rooted(b)||d?.kind!=='local')return false;
    const slot=d.values[b.declarationIndex!];
    return slot?.kind==='literal'&&typeof slot.value==='boolean'&&b.writes.every(({node,statement:s})=>
      s.kind==='assign'&&s.targets.length===1&&s.targets[0]===node&&s.values.length===1&&
      s.values[0]?.kind==='literal'&&typeof s.values[0].value==='boolean');
  }
  const privateMemo=new Map<LexicalBinding,Map<string,boolean>>();
  function privateField(b:LexicalBinding|undefined,key:string):b is LexicalBinding {
    const d=b?.declaration;
    if(!b||!rooted(b)||b.writes.length||d?.kind!=='local')return false;
    const memo=privateMemo.get(b)??new Map<string,boolean>();
    privateMemo.set(b,memo);
    if(memo.has(key))return memo.get(key)!;
    memo.set(key,false);
    const table=d.values[b.declarationIndex!];
    if(table?.kind!=='table'||table.fields.length>80)return false;
    const fields=new Set<string>();
    for(const f of table.fields){
      if(f.key||f.name===undefined||fields.has(f.name)||!primitive(f.value))return false;
      fields.add(f.name);
    }
    if(!fields.has(key))return false;
    const ok=b.reads.every(({node,statement:s,declarationRoot})=>{
      if(--budget<0||declarationRoot)return false;
      const e=parents.get(node) as Expression|undefined;
      if(e?.kind!=='property'||e.object!==node)return false;
      if(s.kind==='compound-assign'&&s.target===e)return false;
      if(s.kind==='assign'&&s.targets.includes(e))return s.targets.length===1&&s.values.length===1&&
        (e.name!==key||primitive(s.values[0]));
      return true;
    });
    memo.set(key,ok);return ok;
  }
  function guard(fn:Extract<Statement,{kind:'function-decl'}>):Guard|undefined {
    const anchor=fn.line===undefined?undefined:evidence.get(fn.line);
    const callee=byDecl.get(fn)?.find(rooted);
    if(!anchor||!fn.local||fn.isVararg||fn.params.length||!callee||
       callee.writes.length||names.get(callee.name)!==1||globals.has(callee.name))return;
    const [one,two]=fn.body.statements;
    let test:Expression|undefined, yes:Expression|undefined, no:Expression|undefined;
    if(fn.body.statements.length===1&&one?.kind==='return'&&one.values.length===1){
      const e=unparen(one.values[0]!);
      if(e.kind==='if-expr'&&!e.branches.length){test=e.test;yes=e.consequent;no=e.alternate;}
    }
    if(fn.body.statements.length===2&&one?.kind==='if'&&!one.branches.length&&!one.alternate&&
        one.consequent.statements.length===1&&two?.kind==='return'&&two.values.length===1){
      const early=one.consequent.statements[0];
      if(early?.kind==='return'&&early.values.length===1){test=one.test;yes=early.values[0];no=two.values[0];}
    }
    if(!test||!yes||!no)return;
    test=unparen(test);yes=unparen(yes);no=unparen(no);
    if(test.kind!=='identifier'||yes.kind!=='property'||yes.object.kind!=='identifier'||
        yes.name!==anchor.name||no.kind!=='literal'||no.value!==anchor.fallback)return;
    const condition=owners.get(test),table=owners.get(yes.object);
    if(!booleanCell(condition)||!privateField(table,yes.name))return;
    return {condition,table,field:yes.name,fallback:anchor.fallback,fn:callee};
  }
  const eligible:Guard[]=[], replacements=new Map<object,Expression>();
  function expression(e:Expression,depth=0):void {
    if(--budget<0||depth>32||!eligible.length)return;
    const recur=(value:Expression)=>expression(value,depth+1);
    if(e.kind==='if-expr'){
      const test=unparen(e.test), yes=unparen(e.consequent), no=unparen(e.alternate);
      if(!e.branches.length&&test.kind==='identifier'&&yes.kind==='property'&&
          yes.object.kind==='identifier'&&no.kind==='literal'){
        const cs:Guard[]=[];
        for(const g of eligible){
          if(--budget<0)return;
          if(owners.get(test)===g.condition&&owners.get(yes.object)===g.table&&
            yes.name===g.field&&no.value===g.fallback)cs.push(g);
        }
        if(cs.length===1){
          replacements.set(e,{kind:'call',callee:ident(cs[0]!.fn.name),args:[],open:false});
          recovered?.add(cs[0]!.fn.name);return;
        }
      }
      recur(e.test);recur(e.consequent);recur(e.alternate);
      for(const b of e.branches){recur(b.test);recur(b.value);}
    }else if(e.kind==='paren')recur(e.expression);
    else if(e.kind==='binary'){recur(e.left);recur(e.right);}
    else if(e.kind==='unary')recur(e.argument);
    else if(e.kind==='call'){recur(e.callee);e.args.forEach(recur);}
    else if(e.kind==='method-call'){recur(e.object);e.args.forEach(recur);}
  }
  for(const s of ast.body.statements){
    if(--budget<0)return ast;
    if(s.kind==='function-decl'){
      const entry=guard(s);
      if(entry)eligible.push(entry);
    }else if(s.kind==='assign'||s.kind==='local'||s.kind==='return')s.values.forEach(e=>expression(e));
    else if(s.kind==='expression-stmt')expression(s.expression);
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
