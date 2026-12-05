import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Chunk,type Expression,type FunctionDeclaration,type Statement} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import type {BytecodeModule} from '../decode/Prototype.js';
import {closedLiteralMethod,privateMethodClone} from './PrivateMethodClone.js';

type Local=Extract<Statement,{kind:'local'}>;
type Field={owner:LexicalBinding;name:string};
type Method={owner:LexicalBinding;name:string;key:string};
const peel=(e:Expression|undefined):Expression|undefined=>{
  while(e?.kind==='paren')e=e.expression;
  return e;
};
const primitive=(e:Expression|undefined)=>e?.kind==='literal'&&
  (e.value===null||typeof e.value==='string'||typeof e.value==='number'||typeof e.value==='boolean');

/** Recover a copied scalar guard only when all receiver tables are closed
 * private records, and the sole method cannot observe a changed call frame.
 * Retain argument staging in the caller; never move post-guard operations. */
export function recoverNativePrivateMethodGuard(ast:Chunk,module:BytecodeModule,recovered?:Set<string>):Chunk {
  const root=module.prototypes[module.mainProtoId];
  if(!root?.lineInfo||module.prototypes.length>300||ast.body.statements.length>2400||
     !module.prototypes.some(p=>p!==root&&p.numParams===0&&p.numUpvalues>0&&p.instructions.some(i=>i.opcode===Op.NAMECALL)))
    return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>(),defs=new Map<object,LexicalBinding[]>(),names=new Map<string,number>();
  const order=new Map(ast.body.statements.map((s,i)=>[s,i]));
  for(const b of bindings){
    for(const ref of [...b.reads,...b.writes])owners.set(ref.node,b);
    const group=defs.get(b.declaration)??[];group.push(b);defs.set(b.declaration,group);
    names.set(b.name,(names.get(b.name)??0)+1);
  }
  const parents=new Map<object,object>(),shared=new Set<object>(),seen=new Set<object>(),pending:object[]=[ast.body];
  const metadata=new Set(['definition','slotDefinitions','debugDeclaration','creationSite','closureIdentity','evaluation',
    'comparisonSite','nativeReturn','nativeTableSite']);
  let fuel=95000;
  while(pending.length){
    if(--fuel<0)return ast;
    const node=pending.pop()!;
    if(seen.has(node))continue;
    seen.add(node);
    for(const [k,v] of Object.entries(node)){
      if(!v||typeof v!=='object'||metadata.has(k))continue;
      if(parents.has(v)&&parents.get(v)!==node)shared.add(v);
      parents.set(v,node);pending.push(v);
    }
  }
  const binding=(e:Expression|undefined)=>e&&!shared.has(e)?owners.get(e):undefined;
  const at=(n:Statement|Expression)=>order.get(n as Statement)??Infinity;
  function field(e:Expression|undefined):Field|undefined {
    e=peel(e);
    if(e?.kind!=='property'||e.object.kind!=='identifier')return;
    const owner=binding(e.object);
    return owner&&{owner,name:e.name};
  }
  function equal(a:Field|undefined,b:Field|undefined):boolean{return !!a&&!!b&&a.owner===b.owner&&a.name===b.name;}
  function table(b:LexicalBinding,before:number) {
    const d=b.declaration;
    if(b.scope!==ast.body||b.depth!==0||b.writes.length||d.kind!=='local'||at(d)>=before)return;
    const value=d.values[b.declarationIndex!];
    if(value?.kind==='table'&&value.fields.length<=40)return value;
  }
  function privateField(f:Field,before:number):boolean {
    const init=table(f.owner,before);
    if(!init||!init.fields.some(x=>x.name===f.name)||init.fields.some(x=>x.name===undefined||x.key||!primitive(x.value)))return false;
    return f.owner.reads.every(({node,statement:s,declarationRoot})=>{
      if(--fuel<0||declarationRoot||shared.has(node))return false;
      const e=parents.get(node) as Expression|undefined;
      if(e?.kind!=='property'||e.object!==node)return false;
      if(s.kind==='compound-assign'&&s.target===e)return false;
      if(s.kind==='assign'&&s.targets.includes(e))
        return s.targets.length===1&&s.values.length===1&&primitive(s.values[0]);
      return true;
    });
  }
  function method(e:Expression|undefined):Method|undefined {
    e=peel(e);
    if(e?.kind!=='method-call'||e.object.kind!=='identifier'||e.open||e.args.length!==1)return;
    const v=peel(e.args[0]),owner=binding(e.object);
    if(owner&&v?.kind==='literal'&&typeof v.value==='string')return {owner,name:e.name,key:v.value};
  }
  function privateMethod(m:Method,key:string,before:number):boolean {
    const init=table(m.owner,before),site=init?.nativeTableSite;
    if(!init||init.fields.length||!site||site.ownerProtoId!==root!.id)return false;
    const refs=m.owner.reads.filter(x=>x.declarationRoot);
    if(refs.length!==1)return false;
    const f=refs[0]!.statement;
    if(f.kind!=='function-decl'||f.local||f.name!==m.owner.name+'.'+m.name||
       at(f)<=at(m.owner.declaration)||at(f)>=before||f.params.length!==2||f.isVararg||
       !closedLiteralMethod(module,f))return false;
    const closure=f.closureIdentity!;
    const entry=root!.instructions.findIndex(x=>x.pc===closure.pc);
    const put=root!.instructions[entry+1],k=root!.constants[put?.aux??-1];
    if(entry<0||root!.instructions[entry]!.a!==put?.a||put?.opcode!==Op.SETTABLEKS||
      put.b!==site.register||put.pc<=site.pc||k?.kind!=='string'||k.value!==m.name)return false;
    const ret=f.body.statements[0];
    const v=ret?.kind==='return'&&ret.values.length===1?peel(ret.values[0]):undefined;
    const item=v?.kind==='table'&&v.fields.length===1?v.fields[0]:undefined;
    const cmp=peel(item?.value);
    if(f.body.statements.length!==1||item?.name!==key||item.key||cmp?.kind!=='binary'||cmp.op!=='==')return false;
    const p=defs.get(f)?.find(x=>x.scope===f.body&&x.declarationIndex===1),a=peel(cmp.left),z=peel(cmp.right);
    if(!p||p.writes.length||!((binding(a)===p&&z?.kind==='literal'&&typeof z.value==='string')||
       (binding(z)===p&&a?.kind==='literal'&&typeof a.value==='string')))return false;
    return m.owner.reads.every(({node,declarationRoot})=>{
      if(--fuel<0)return false;
      if(declarationRoot)return true;
      const x=parents.get(node) as Expression|undefined;
      return !shared.has(node)&&x?.kind==='method-call'&&x.object===node&&method(x)?.name===m.name;
    });
  }
  type Guard={fn:FunctionDeclaration;a:Field;b:Field;yes:Field;no:Field;m:Method;check:string};
  function middle(test:Expression|undefined,entry:Local):string|undefined {
    const expr=peel(test),r=defs.get(entry)?.[0];
    if(!r||r.writes.length||r.captured||expr?.kind!=='binary'||expr.op!=='and'||binding(peel(expr.left))!==r)return;
    const f=field(expr.right);
    if(f?.owner===r)return f.name;
  }
  function early(s:Statement|undefined){
    if(s?.kind!=='if'||s.branches.length||s.alternate)return;
    const [ret]=s.consequent.statements;
    if(s.consequent.statements.length===1&&ret?.kind==='return'&&ret.values.length===1)
      return field(ret.values[0]);
  }
  function template(fn:FunctionDeclaration):Guard|undefined {
    if(fn.params.length||fn.isVararg||names.get(fn.name)!==1||globals.has(fn.name)||defs.get(fn)?.[0]?.writes.length)return;
    const [first,second,tail]=fn.body.statements;
    if(fn.body.statements.length!==3||first?.kind!=='if'||second?.kind!=='if'||second.branches.length||second.alternate||
      tail?.kind!=='return'||tail.values.length!==1)return;
    const [entry,result]=second.consequent.statements;
    if(second.consequent.statements.length!==2||entry?.kind!=='local'||entry.names.length!==1||entry.values.length!==1||
      result?.kind!=='if')return;
    const a=field(first.test),b=field(second.test),yes=early(first),no=field(tail.values[0]),
      m=method(entry.values[0]),check=middle(result.test,entry),also=early(result);
    if(!a||!b||!yes||!no||!m||!check||!equal(yes,also)||
       ![a,b,yes,no].every(x=>privateField(x,at(fn)))||!privateMethod(m,check,at(fn)))return;
    return {fn,a,b,yes,no,m,check};
  }
  function assigned(s:Statement|undefined,result:LexicalBinding):Expression|undefined {
    if(s?.kind==='assign'&&s.targets.length===1&&s.values.length===1&&binding(s.targets[0])===result)
      return peel(s.values[0]);
  }
  function restore(s:Statement|undefined,result:LexicalBinding,g:Guard):boolean {
    if(s?.kind!=='if'||s.branches.length!==1||!s.alternate||
      s.consequent.statements.length!==1||s.alternate.statements.length!==1||
      !equal(field(s.test),g.a)||!equal(field(assigned(s.consequent.statements[0],result)),g.yes)||
      !equal(field(assigned(s.alternate.statements[0],result)),g.no))return false;
    const branch=s.branches[0]!;
    if(!equal(field(branch.test),g.b)||branch.body.statements.length!==2)return false;
    const [entry,value]=branch.body.statements;
    if(entry?.kind!=='local'||entry.names.length!==1||entry.values.length!==1)return false;
    const m=method(entry.values[0]),v=assigned(value,result);
    return m?.owner===g.m.owner&&m.name===g.m.name&&m.key===g.m.key&&
      v?.kind==='if-expr'&&!v.branches.length&&middle(v.test,entry)===g.check&&
      equal(field(v.consequent),g.yes)&&equal(field(v.alternate),g.no);
  }
  const candidates:Guard[]=[],replacements=new Map<object,object>(),used=new Set<string>();
  for(const fn of ast.body.statements){
    if(--fuel<0)return ast;
    if(fn.kind!=='function-decl'||!fn.local)continue;
    const t=template(fn);
    if(t)candidates.push(t);
    // Do not add a captured local to an already-over-limit caller or to more
    // than one unknown scope; only a direct root sibling is accepted.
    if((fn.closureIdentity?.captureCount??255)>6||!candidates.length)continue;
    const ss=fn.body.statements;
    for(let i=0;i<ss.length-1;i++){
      if(--fuel<0)return ast;
      const d=ss[i],s=ss[i+1];
      if(d?.kind!=='local'||d.names.length!==1||d.values.length||!s)continue;
      const local=defs.get(d)?.[0];
      if(!local||local.captured||local.writes.length!==3||local.writes.some(r=>shared.has(r.node)))continue;
      const hits=candidates.filter(g=>g.fn!==fn&&restore(s,local,g)&&privateMethodClone(module,g.fn,fn));
      if(hits.length!==1)continue;
      const g=hits[0]!;
      const next:Statement={...d,definition:undefined,values:[{kind:'call',callee:ident(g.fn.name),args:[],open:false}]};
      replacements.set(fn.body,{...fn.body,statements:[...ss.slice(0,i),next,...ss.slice(i+2)]});
      used.add(g.fn.name);
      break;
    }
  }
  if(fuel<0||!replacements.size)return ast;
  for(const name of used)recovered?.add(name);
  return replaceReferences(ast,replacements);
}
