import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Block,type Chunk,type Expression,type Statement} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';

type Read=Extract<Expression,{kind:'property'}>;
type Loop=Extract<Statement,{kind:'while'}>;
type Local=Extract<Statement,{kind:'local'}>;
interface Shape {key:string;next:string}
interface Search extends Shape {name:string}
const unparen=(e:Expression):Expression=>{while(e.kind==='paren')e=e.expression;return e;};
const literal=(e:Expression|undefined,value:unknown):boolean=>e?.kind==='literal'&&Object.is(e.value,value);

function linkedSearchAnchors(module:BytecodeModule):Map<number,Shape> {
  const root=module.prototypes[module.mainProtoId];
  const out=new Map<number,Shape>();
  if(!root?.lineInfo||root.instructions.length>20000)return out;
  const lines=new Map<number,number>(), created=new Map<number,number>();
  for(const p of module.prototypes)if(p!==root)lines.set(p.lineDefined,(lines.get(p.lineDefined)??0)+1);
  for(const [index,i] of root.instructions.entries()){
    const c=root.constants[i.d];
    const id=i.opcode===Op.NEWCLOSURE?root.childProtoIds[i.d]:i.opcode===Op.DUPCLOSURE&&c?.kind==='closure'?c.protoId:undefined;
    if(id!==undefined&&!created.has(id))created.set(id,index);
  }
  let fuel=120000;
  for(const [id,index] of created){
    const p=module.prototypes[id];
    if(!p?.lineInfo||p.numParams!==2||p.isVararg||p.numUpvalues||p.instructions.length>16||lines.get(p.lineDefined)!==1)continue;
    const reads=p.instructions.filter(i=>i.opcode===Op.GETTABLEKS);
    const loop=p.instructions.find(i=>i.opcode===Op.JUMPBACK);
    const nil=p.instructions.find(i=>i.opcode===Op.JUMPXEQKNIL);
    if(reads.length!==2||!loop||!nil||loop.jumpTarget!==nil.pc||reads[0]!.pc>=reads[1]!.pc)continue;
    const k=p.constants[reads[0]!.aux!],n=p.constants[reads[1]!.aux!];
    const a=lineAt(p,reads[0]!.pc),b=lineAt(p,reads[1]!.pc),l=lineAt(p,loop.pc);
    if(k?.kind!=='string'||n?.kind!=='string'||k.value===n.value||a===undefined||b===undefined||
      l===undefined||a===b||l===a)continue;
    const field=(i:typeof reads[number],line:number,key:string)=>{
      const c=root.constants[i.aux!];
      return i.opcode===Op.GETTABLEKS&&lineAt(root,i.pc)===line&&c?.kind==='string'&&c.value===key;
    };
    for(let j=index+1;j<root.instructions.length;j++){
      if(--fuel<0)return out;
      if(!field(root.instructions[j]!,a,k.value))continue;
      let linked=false;
      for(let q=j+1;q<Math.min(j+13,root.instructions.length);q++){
        const i=root.instructions[q]!;
        if(field(i,b,n.value))linked=true;
        if(i.opcode===Op.JUMPBACK){
          if(linked&&lineAt(root,i.pc)===l&&i.jumpTarget!==undefined&&i.jumpTarget<root.instructions[j]!.pc)
            out.set(p.lineDefined,{key:k.value,next:n.value});
          break;
        }
      }
      if(out.has(p.lineDefined))break;
    }
  }
  return out;
}

/** Restore a copied linked search over a proved private, finite record
 * chain. Unproved parameters/proxy tables keep their original loop and
 * observable lookup/frame behavior. */
export function recoverNativeLinkedSearch(ast:Chunk,module:BytecodeModule,recovered?:Set<string>):Chunk {
  const native=linkedSearchAnchors(module);
  if(!native.size)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>(),decls=new Map<object,LexicalBinding[]>(),names=new Map<string,number>();
  for(const b of bindings){
    names.set(b.name,(names.get(b.name)??0)+1);
    const group=decls.get(b.declaration)??[];group.push(b);decls.set(b.declaration,group);
    for(const ref of [...b.reads,...b.writes])owners.set(ref.node,b);
  }
  const parents=new Map<object,object>(), shared=new Set<object>(), seen=new Set<object>();
  const pending:object[]=[ast.body];
  let fuel=100000;
  while(pending.length){
    if(--fuel<0)return ast;
    const v=pending.pop()!;
    if(seen.has(v))continue;
    seen.add(v);
    for(const [key,x] of Object.entries(v)){
      if(!x||typeof x!=='object'||['definition','debugDeclaration','slotDefinitions','evaluation','comparisonSite',
        'closureIdentity','creationSite','nativeReturn','nativeTableSite'].includes(key))continue;
      if(parents.has(x)&&parents.get(x)!==v)shared.add(x);
      parents.set(x,v);pending.push(x);
    }
  }
  const owner=(e:Expression):LexicalBinding|undefined=>shared.has(e)?undefined:owners.get(e);
  const parent=(e:Expression):Expression|undefined=>shared.has(e)?undefined:parents.get(e) as Expression|undefined;
  function read(e:Expression|undefined,key:string,node:LexicalBinding):e is Read {
    return e?.kind==='property'&&e.name===key&&e.object.kind==='identifier'&&owner(e.object)===node;
  }
  function isNilTest(e:Expression|undefined,node:LexicalBinding):boolean {
    return e?.kind==='binary'&&(e.op==='~='||e.op==='==')&&
      (e.left.kind==='identifier'&&owner(e.left)===node&&literal(e.right,null)||
       e.right.kind==='identifier'&&owner(e.right)===node&&literal(e.left,null));
  }
  function step(s:Statement|undefined,node:LexicalBinding,next:string):boolean {
    return s?.kind==='assign'&&s.targets.length===1&&s.values.length===1&&s.targets[0]?.kind==='identifier'&&
      owner(s.targets[0])===node&&read(s.values[0],next,node);
  }
  const nilGuard=(e:Expression,node:LexicalBinding)=>e.kind==='binary'&&e.op==='~='&&isNilTest(e,node);
  function canonicalTest(loop:Loop,node:LexicalBinding,shape:Shape):Expression|undefined {
    const [test,advance]=loop.body.statements;
    if(!nilGuard(loop.test,node)||loop.body.statements.length!==2||test?.kind!=='if'||test.branches.length||
       test.alternate||!step(advance,node,shape.next))return;
    const cmp=unparen(test.test);
    if(cmp.kind==='binary'&&cmp.op==='=='){
      if(read(cmp.left,shape.key,node))return unparen(cmp.right);
      if(read(cmp.right,shape.key,node))return unparen(cmp.left);
    }
  }
  function target(s:Statement):Search|undefined {
    if(s.kind!=='function-decl'||!s.local||s.params.length!==2||s.isVararg||s.line===undefined)return;
    const shape=native.get(s.line);
    if(!shape||s.body.statements.length!==2||names.get(s.name)!==1||globals.has(s.name))return;
    const b=decls.get(s)??[],f=b.find(x=>x.scope===ast.body),node=b.find(x=>x.scope===s.body&&x.declarationIndex===0),
      kind=b.find(x=>x.scope===s.body&&x.declarationIndex===1);
    if(!f||f.writes.length||!node||!kind||kind.writes.length)return;
    const [loop,last]=s.body.statements;
    if(loop?.kind!=='while'||last?.kind!=='return'||last.values.length!==1||!literal(last.values[0],false))return;
    const test=loop.body.statements[0],tag=canonicalTest(loop,node,shape);
    if(tag?.kind!=='identifier'||owner(tag)!==kind||test?.kind!=='if'||test.consequent.statements.length!==1)return;
    const early=test.consequent.statements[0];
    if(early?.kind!=='return'||early.values.length!==1||!literal(early.values[0],true))return;
    return {...shape,name:f.name};
  }
  function record(e:Expression,shape:Shape,depth=0):boolean {
    if(--fuel<0||depth>16||e.kind!=='table'||e.fields.length>2)return false;
    const keys=new Map<string,Expression>();
    for(const f of e.fields){
      if(!f.name||f.key||keys.has(f.name)||f.name!==shape.next&&f.name!==shape.key)return false;
      keys.set(f.name,f.value);
    }
    const key=keys.get(shape.key),next=keys.get(shape.next);
    return key?.kind==='literal'&&typeof key.value==='string'&&(!next||literal(next,null)||record(next,shape,depth+1));
  }
  const proved=new Map<LexicalBinding,Map<Search,boolean>>();
  function privateTree(b:LexicalBinding,shape:Search):boolean {
    const memo=proved.get(b)??new Map<Search,boolean>();
    proved.set(b,memo);
    if(memo.has(shape))return memo.get(shape)!;
    memo.set(shape,false);
    const d=b.declaration;
    if(d.kind!=='local'||b.scope!==ast.body||b.captured||b.writes.length)return false;
    const init=d.values[b.declarationIndex!];
    if(!init||!record(init,shape))return false;
    for(const ref of b.reads){
      if(--fuel<0||ref.declarationRoot||shared.has(ref.node))return false;
      if(isNilTest(parent(ref.node),b))continue;
      const local=ref.statement;
      if(local.kind!=='local'||local.names.length!==1||local.values[0]!==ref.node||local.values.length!==1)return false;
      const alias=decls.get(local)?.[0];
      if(!alias||alias.captured||alias.writes.some(w=>!step(w.statement,alias,shape.next)))return false;
      for(const ar of alias.reads){
        if(--fuel<0||ar.declarationRoot||shared.has(ar.node))return false;
        const property=parent(ar.node);
        if(isNilTest(property,alias))continue;
        if(property?.kind!=='property'||property.object!==ar.node)return false;
        if(property.name===shape.next){
          if(!step(ar.statement,alias,shape.next)||ar.statement.kind!=='assign'||ar.statement.values[0]!==property)return false;
        }else if(property.name===shape.key){
          const compare=parent(property);
          if(compare?.kind!=='binary'||compare.op!=='=='||
            (compare.left!==property||compare.right.kind!=='literal'||typeof compare.right.value!=='string')&&
            (compare.right!==property||compare.left.kind!=='literal'||typeof compare.left.value!=='string'))return false;
        }else return false;
      }
    }
    memo.set(shape,true);return true;
  }
  function confined(binding:LexicalBinding,loop:Loop):boolean {
    const used=new Set<object>(), q:object[]=[loop];
    while(q.length){
      if(--fuel<0||used.size>150)return false;
      const x=q.pop()!;
      if(used.has(x))continue;
      used.add(x);
      for(const v of Object.values(x))if(v&&typeof v==='object')q.push(v);
    }
    return [...binding.reads,...binding.writes].every(r=>used.has(r.node));
  }
  function copied(alias:Local,flag:Local,loop:Loop,s:Search):Expression|undefined {
    if(alias.names.length!==1||alias.values.length!==1||flag.names.length!==1||flag.values.length!==1||
        alias.values[0]?.kind!=='identifier'||!literal(flag.values[0],false))return;
    const tree=owner(alias.values[0]),node=decls.get(alias)?.[0],result=decls.get(flag)?.[0];
    if(!tree||!node||!result||!privateTree(tree,s)||node.captured||result.captured)return;
    if(!confined(node,loop))return;
    const key=canonicalTest(loop,node,s);
    const branch=loop.body.statements[0];
    if(key?.kind!=='literal'||typeof key.value!=='string'||branch?.kind!=='if'||
       branch.consequent.statements.length!==2)return;
    const [write,stop]=branch.consequent.statements;
    if(write?.kind!=='assign'||write.targets.length!==1||write.values.length!==1||
      write.targets[0]?.kind!=='identifier'||owner(write.targets[0])!==result||!literal(write.values[0],true)||
      stop?.kind!=='break')return;
    return {kind:'call',callee:ident(s.name),args:[ident(tree.name),{kind:'literal',value:key.value}],open:false};
  }
  function storedBoolean(s:Statement|undefined,value:boolean):LexicalBinding|undefined {
    if(s?.kind==='assign'&&s.targets.length===1&&s.values.length===1&&s.targets[0]?.kind==='identifier'&&
       literal(s.values[0],value))return owner(s.targets[0]);
  }
  /** Some expanded searches keep the failure path as an explicit tail
   * flag and write their result into a reused cell. Exactly one true/false
   * store happens; with no observer of that cell during the private walk,
   * the recovered call can supply that same store without the tail flag. */
  function copiedTail(alias:Local,pending:Local,loop:Loop,tail:Statement,search:Search):Statement|undefined {
    if(alias.names.length!==1||alias.values.length!==1||pending.names.length!==1||pending.values.length!==1||
       alias.values[0]?.kind!=='identifier'||!literal(pending.values[0],true))return;
    const tree=owner(alias.values[0]),node=decls.get(alias)?.[0],run=decls.get(pending)?.[0];
    if(!tree||!node||!run||!privateTree(tree,search)||node.captured||run.captured||!confined(node,loop))return;
    const key=canonicalTest(loop,node,search),hit=loop.body.statements[0];
    if(key?.kind!=='literal'||typeof key.value!=='string'||hit?.kind!=='if'||hit.consequent.statements.length!==3)return;
    const [yes,stopTail,stop]=hit.consequent.statements;
    const result=storedBoolean(yes,true);
    if(!result||result.depth!==0||result.captured||result===node||result===run||stop?.kind!=='break'||
       storedBoolean(stopTail,false)!==run||tail.kind!=='if'||tail.branches.length||tail.alternate||
       tail.test.kind!=='identifier'||owner(tail.test)!==run||tail.consequent.statements.length!==1||
       storedBoolean(tail.consequent.statements[0],false)!==result)return;
    if(run.reads.length!==1||run.reads[0]?.node!==tail.test||run.writes.length!==1||run.writes[0]?.statement!==stopTail||
       result.name===node.name||result.name===run.name)return;
    return {kind:'assign',targets:[ident(result.name)],
      values:[{kind:'call',callee:ident(search.name),args:[ident(tree.name),{kind:'literal',value:key.value}],open:false}]};
  }
  interface Wrapper {
    name:string; search:Search; inside:string; outside:string; nativeStrings:Set<string>; nilResults:Set<number>;
  }
  const targets:Search[]=[], wrappers:Wrapper[]=[], replacements=new Map<object,object>(), usedHelpers=new Set<string>();
  function prefix(value:Expression,kind:LexicalBinding):string|undefined {
    const e=unparen(value);
    if(e.kind==='binary'&&e.op==='..'&&e.left.kind==='literal'&&typeof e.left.value==='string'&&
       e.left.value.length<=96&&e.right.kind==='identifier'&&owner(e.right)===kind)return e.left.value;
  }
  function nativeStrings(line:number):{strings:Set<string>;nilResults:Set<number>} {
    const main=module.prototypes[module.mainProtoId]!;
    const candidates=module.prototypes.filter(p=>p!==main&&p.lineDefined===line);
    const strings=new Set<string>(),nilResults=new Set<number>(), result={strings,nilResults};
    if(candidates.length!==1)return result;
    const child=candidates[0]!;
    if(child.numParams!==2||child.numUpvalues||child.isVararg||child.instructions.length>80)return result;
    const concat=child.instructions.filter(i=>i.opcode===Op.CONCAT);
    const concatLines=new Set(concat.map(i=>lineAt(child,i.pc)));
    if(concatLines.size===0||concatLines.has(undefined))return result;
    const headNil=child.instructions.slice(0,5).find(i=>i.opcode===Op.JUMPXEQKNIL&&i.a===0);
    const firstLine=headNil&&lineAt(child,headNil.pc);
    const last=concat.at(-1),lastLine=last&&lineAt(child,last.pc);
    let created=false;
    for(const [k,i] of main.instructions.entries()){
      if(--fuel<0)return {strings:new Set(),nilResults:new Set()};
      if(!created){
        const c=main.constants[i.d];
        const id=i.opcode===Op.NEWCLOSURE?main.childProtoIds[i.d]:
          i.opcode===Op.DUPCLOSURE&&c?.kind==='closure'?c.protoId:undefined;
        created=id===child.id;
        continue;
      }
      if((i.opcode===Op.LOADK||i.opcode===Op.LOADKX)&&concatLines.has(lineAt(main,i.pc))){
        const c=main.constants[i.constantIndex??i.d];
        if(c?.kind==='string'&&c.value.length<=256){
          strings.add(c.value);
          const prior=main.instructions[k-1];
          // Real inlining may elide every table read but retain the false
          // value of the original `start ~= nil` on its own source line.
          if(firstLine!==undefined&&lastLine!==undefined&&firstLine!==lastLine&&lineAt(main,i.pc)===lastLine&&
            prior?.opcode===Op.LOADB&&prior.b===0&&prior.c===0&&prior.a!==i.a&&lineAt(main,prior.pc)===firstLine)
            nilResults.add(i.pc);
        }
      }
    }
    return result;
  }
  function wrapper(s:Statement):Wrapper|undefined {
    if(!targets.length||s.kind!=='function-decl'||!s.local||s.isVararg||s.params.length!==2||
       s.line===undefined||names.get(s.name)!==1||globals.has(s.name))return;
    const bindings=decls.get(s)??[],f=bindings.find(x=>x.scope===ast.body),
      start=bindings.find(x=>x.scope===s.body&&x.declarationIndex===0),
      kind=bindings.find(x=>x.scope===s.body&&x.declarationIndex===1);
    if(!f||f.writes.length||!start||start.writes.length||!kind||kind.writes.length)return;
    const [first,second,third]=s.body.statements;
    let path:Statement[]|undefined,last:Statement|undefined;
    if(s.body.statements.length===5&&first?.kind==='if'&&!first.branches.length&&!first.alternate&&
       first.consequent.statements.length===1){
      // Identical null guard printed as a negative early return at g1.
      const test=unparen(first.test);
      if(test.kind!=='binary'||test.op!=='=='||!isNilTest(test,start))return;
      path=s.body.statements.slice(1);last=first.consequent.statements[0];
    }else{
      let branch:Statement|undefined,test:Expression|undefined;
      if(s.body.statements.length===3&&first?.kind==='local'&&first.names.length===1&&first.values.length===1&&
         second?.kind==='if'&&second.test.kind==='identifier'&&owner(second.test)===decls.get(first)?.[0]){
        branch=second;last=third;test=first.values[0];
      }else if(s.body.statements.length===2&&first?.kind==='if'){
        branch=first;last=second;test=first.test;
      }
      if(!test||!nilGuard(unparen(test),start)||branch?.kind!=='if'||branch.branches.length||branch.alternate)return;
      path=branch.consequent.statements;
    }
    if(path.length!==4||last?.kind!=='return'||last.values.length!==1)return;
    const [decl,flag,loop,ret]=path;
    if(decl?.kind!=='local'||decl.names.length!==1||decl.values.length!==1||decl.values[0]?.kind!=='identifier'||
       owner(decl.values[0])!==start||flag?.kind!=='local'||flag.names.length!==1||flag.values.length!==1||
       !literal(flag.values[0],false)||loop?.kind!=='while'||ret?.kind!=='return'||ret.values.length!==1)return;
    const node=decls.get(decl)?.[0],got=decls.get(flag)?.[0],out=unparen(ret.values[0]!);
    if(!node||!got||out.kind!=='if-expr'||out.branches.length||out.test.kind!=='identifier'||owner(out.test)!==got)return;
    const y=prefix(out.consequent,kind),n=prefix(out.alternate,kind);
    if(y===undefined||n===undefined||y===n||prefix(last.values[0]!,kind)!==n)return;
    const guard=loop.body.statements[0];
    if(guard?.kind!=='if'||guard.consequent.statements.length!==2)return;
    const [write,stop]=guard.consequent.statements;
    if(write?.kind!=='assign'||write.targets.length!==1||write.values.length!==1||
       write.targets[0]?.kind!=='identifier'||owner(write.targets[0])!==got||
       !literal(write.values[0],true)||stop?.kind!=='break')return;
    const possible=targets.filter(search=>{
      const test=canonicalTest(loop,node,search);
      return test?.kind==='identifier'&&owner(test)===kind;
    });
    if(possible.length!==1)return;
    const proof=nativeStrings(s.line);
    return proof.strings.size?{name:s.name,search:possible[0]!,inside:y,outside:n,nativeStrings:proof.strings,
      nilResults:proof.nilResults}:undefined;
  }
  function rootGuard(test:Expression,tree:LexicalBinding,index:number):boolean {
    const e=unparen(test);
    if(nilGuard(e,tree))return true;
    if(e.kind!=='identifier')return false;
    const cell=owner(e);
    if(!cell||cell.captured)return false;
    let j=index-1;
    let last=ast.body.statements[j];
    if(last?.kind==='local'&&last.values.length===0)last=ast.body.statements[--j];
    if(last?.kind==='local'&&last.names.length===1&&last.values.length===1&&decls.get(last)?.[0]===cell)
      return nilGuard(unparen(last.values[0]!),tree);
    if(last?.kind==='assign'&&last.targets.length===1&&last.targets[0]?.kind==='identifier'&&
       owner(last.targets[0])===cell&&last.values.length===1)return nilGuard(unparen(last.values[0]!),tree);
    return false;
  }
  function wrapped(s:Statement,index:number):Statement|undefined {
    if(s.kind!=='if'||s.branches.length||s.consequent.statements.length!==4||s.alternate?.statements.length!==1)return;
    const [alias,flag,loop,yes]=s.consequent.statements,no=s.alternate.statements[0];
    if(alias?.kind!=='local'||flag?.kind!=='local'||loop?.kind!=='while'||yes?.kind!=='assign'||
       no?.kind!=='assign'||yes.targets.length!==1||no.targets.length!==1||yes.values.length!==1||
       no.values.length!==1||yes.targets[0]?.kind!=='identifier'||no.targets[0]?.kind!=='identifier')return;
    const result=owner(yes.targets[0]),flagBinding=decls.get(flag)?.[0],
      tree=alias.values[0]?.kind==='identifier'?owner(alias.values[0]):undefined;
    const chosen=unparen(yes.values[0]!);
    if(!result||result!==owner(no.targets[0])||!flagBinding||!tree||!rootGuard(s.test,tree,index)||
       chosen.kind!=='if-expr'||chosen.branches.length||chosen.test.kind!=='identifier'||owner(chosen.test)!==flagBinding)return;
    const found:Expression[]=[];
    for(const w of wrappers){
      if(--fuel<0)return;
      const call=copied(alias,flag,loop,w.search);
      if(call?.kind!=='call'||call.args[1]?.kind!=='literal'||typeof call.args[1].value!=='string')continue;
      const key=call.args[1].value,y=w.inside+key,n=w.outside+key;
      if(!w.nativeStrings.has(y)||!w.nativeStrings.has(n)||
        !literal(unparen(chosen.consequent),y)||!literal(unparen(chosen.alternate),n)||!literal(unparen(no.values[0]!),n))continue;
      found.push({...call,callee:ident(w.name)});
    }
    if(found.length!==1)return;
    const call=found[0]!;
    if(call.kind==='call'&&call.callee.kind==='identifier')usedHelpers.add(call.callee.name);
    return {kind:'assign',targets:yes.targets,values:[call]};
  }
  function statement(s:Statement,depth:number):void {
    if(s.kind==='if'){
      block(s.consequent,depth);if(s.alternate)block(s.alternate,depth);
      for(const b of s.branches)block(b.body,depth);
    }else if(s.kind==='do'||s.kind==='while'||s.kind==='repeat'||s.kind==='numeric-for'||s.kind==='generic-for')
      block(s.body,depth);
  }
  function block(b:Block,depth:number):void {
    if(--fuel<0||depth>40||!targets.length)return;
    const statements:Statement[]=[];
    let changed=false;
    for(let i=0;i<b.statements.length;i++){
      if(--fuel<0)return;
      const now=b.statements[i]!, flag=b.statements[i+1], loop=b.statements[i+2];
      if(now.kind==='local'&&flag?.kind==='local'&&loop?.kind==='while'){
        const hits:Expression[]=[];
        for(const s of targets){if(--fuel<0)return;const e=copied(now,flag,loop,s);if(e)hits.push(e);}
        if(hits.length===1){
          const call=hits[0]!;
          if(call.kind==='call'&&call.callee.kind==='identifier')usedHelpers.add(call.callee.name);
          statements.push({...flag,values:[call],definition:undefined});
          changed=true;i+=2;continue;
        }
        const tail=b.statements[i+3];
        if(!hits.length&&tail){
          const restored:Statement[]=[];
          for(const s of targets){if(--fuel<0)return;const call=copiedTail(now,flag,loop,tail,s);if(call)restored.push(call);}
          if(restored.length===1){
            const update=restored[0]!;
            if(update.kind==='assign'&&update.values[0]?.kind==='call'&&update.values[0].callee.kind==='identifier')
              usedHelpers.add(update.values[0].callee.name);
            statements.push(update);changed=true;i+=3;continue;
          }
        }
      }
      statement(now,depth+1);statements.push(now);
    }
    if(changed)replacements.set(b,replaceReferences({...b,statements},replacements));
  }
  function restoredNilTail(s:Statement):void {
    if(s.kind!=='expression-stmt'||s.expression.kind!=='call'||s.expression.open||
       !wrappers.some(w=>w.nilResults.size))return;
    const call=s.expression,tail=call.args.at(-1),main=module.prototypes[module.mainProtoId]!;
    if(tail?.kind!=='literal'||typeof tail.value!=='string'||
       call.nativeSourceLine===undefined||call.evaluation?.ownerProtoId!==main.id)return;
    const loads:number[]=[];
    for(const [index,i] of main.instructions.entries()){
      if(--fuel<0)return;
      if(i.opcode!==Op.CALL||i.b!==call.args.length+1||lineAt(main,i.pc)!==call.nativeSourceLine)continue;
      const k=main.instructions[index-1];
      if(k?.opcode!==Op.LOADK||k.a!==i.a+call.args.length)continue;
      const value=main.constants[k.d];
      if(value?.kind==='string'&&value.value===tail.value)loads.push(k.pc);
    }
    if(loads.length!==1)return;
    const possible:Expression[]=[];
    for(const w of wrappers){
      if(!w.nilResults.has(loads[0]!)||!tail.value.startsWith(w.outside))continue;
      const key=tail.value.slice(w.outside.length);
      // Numeric concatenation could otherwise produce the same spelling.
      if(!/^[a-zA-Z_][a-zA-Z0-9_ ]{0,63}$/.test(key)||/^(?:nan|inf|infinity)$/i.test(key.trim()))continue;
      possible.push({kind:'call',callee:ident(w.name),args:[
        {kind:'literal',value:null},{kind:'literal',value:key},
      ],open:false});
    }
    if(possible.length!==1)return;
    const v=possible[0]!;
    if(v.kind==='call'&&v.callee.kind==='identifier')usedHelpers.add(v.callee.name);
    // The original load supplied exactly one final argument.
    const args=call.args.slice();
    args[args.length-1]={kind:'paren',expression:v};
    replacements.set(s,{...s,expression:{...call,args,evaluation:undefined}});
  }
  for(const [i,s] of ast.body.statements.entries()){
    const search=target(s);
    if(search)targets.push(search);
    const template=wrapper(s);
    if(template)wrappers.push(template);
    if(targets.length){
      const call=wrapped(s,i);
      if(call)replacements.set(s,call);
      else if(s.kind==='expression-stmt')restoredNilTail(s);
      else statement(s,1);
    }
  }
  if(fuel<0||!replacements.size)return ast;
  for(const name of usedHelpers)recovered?.add(name);
  return replaceReferences(ast,replacements);
}
