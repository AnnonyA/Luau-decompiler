import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,ident,lit,type Chunk,type CompoundOperator,type Expression,type Statement} from "../ast/Ast.js";
import {forEachDeclaredName,forEachIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {BUILTIN_NAMES,CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {NameAllocator} from "./Naming.js";

type Update=Extract<Statement,{kind:"compound-assign"}>;
type Compare=Extract<Expression,{kind:"binary"}>;
type Fn=Extract<Statement,{kind:"function-decl"}>;
const operators=new Map<CompoundOperator,Opcode>([["+",Opcode.ADDK],["-",Opcode.SUBK],
  ["*",Opcode.MULK],["/",Opcode.DIVK],["%",Opcode.MODK]]);
const writable=new Map<CompoundOperator,Opcode>([["+",Opcode.ADD],["-",Opcode.SUB],
  ["*",Opcode.MUL],["/",Opcode.DIV],["%",Opcode.MOD]]);
const comparators=new Map<string,{op:Opcode;reversed:boolean}>([
  [">",{op:Opcode.JUMPIFLT,reversed:true}],["<",{op:Opcode.JUMPIFLT,reversed:false}],
  [">=",{op:Opcode.JUMPIFLE,reversed:true}],["<=",{op:Opcode.JUMPIFLE,reversed:false}],
]);
function rawNumber(p:Prototype,index:number){
  const i=p.instructions[index];
  if(!i)return;
  if(i.opcode===Opcode.LOADN)return i.d;
  if(i.opcode!==Opcode.LOADK&&i.opcode!==Opcode.LOADKX)return;
  const v=p.constants[i.constantIndex??-1];
  return v?.kind==="number"?v.value:undefined;
}

/** An unrolled numeric loop can be printed as copied updates under nested
 * opposite guards. Recover a finite iteration only when each native copy
 * stores to the same cell, evaluates the same ordered comparison (including
 * the final one) and has exactly the same break destination. */
export function recoverNativeGuardedNumericRolls(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false};
  let marker=false;
  const before:unknown[]=[ast.body];
  while(before.length&&!marker){
    const x=before.pop();if(!x||typeof x!=="object")continue;
    const node=x as Statement;
    marker=node.kind==="compound-assign";
    if(!marker)before.push(...Object.values(x));
  }
  if(!marker)return none;
  const {bindings,globals}=analyzeBindings(ast.body),refs=new Map<object,LexicalBinding|null>(),decl=new Map<Statement,LexicalBinding>();
  const fnDecl=new Map<Fn,LexicalBinding>(),spellings=new Map<string,number>();
  // A new lexical counter is not visible to runtime callbacks; do not emit
  // it where the chunk explicitly observes its own environment or frames.
  if(["getfenv","setfenv","debug","_G"].some(g=>globals.has(g)))return none;
  for(const b of bindings){
    spellings.set(b.name,(spellings.get(b.name)??0)+1);
    if(b.declaration.kind==="function-decl"&&b.scope!==b.declaration.body)fnDecl.set(b.declaration,b);
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)decl.set(b.declaration,b);
    for(const r of [...b.reads,...b.writes])refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  const known=new Set(globals);
  forEachDeclaredName(ast.body,n=>known.add(n));forEachIdentifier(ast.body,n=>known.add(n));
  const fresh=new NameAllocator(known);
  function witness(id:number){
    const p=module.prototypes[id],raw=p&&normalizationSource(p);
    if(!p||!raw?.lineInfo||raw.feedback.length||raw.instructions.length>20000||raw.maxStackSize>165)return;
    const sites=new Map(raw.instructions.map((op,i)=>[op.pc,i])),mapping=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const targets=new Map<number,number[]>();
    for(const i of raw.instructions)if(i.jumpTarget!==undefined){
      const a=targets.get(i.jumpTarget)??[];a.push(i.pc);targets.set(i.jumpTarget,a);
    }
    return {raw,sites,mapping,targets};
  }
  const cache=new Map<number,ReturnType<typeof witness>>();
  const system=(id:number)=>{if(!cache.has(id))cache.set(id,witness(id));return cache.get(id);};
  const update=(s:Statement|undefined):s is Update=>s?.kind==="compound-assign"&&s.target.kind==="identifier"&&
    s.value.kind==="literal"&&typeof s.value.value==="number"&&Number.isFinite(s.value.value)&&operators.has(s.op);
  function condition(value:Expression,home:LexicalBinding):Compare|undefined{
    if(value.kind!=="unary"||value.op!=="not")return;
    const test=value.argument.kind==="paren"?value.argument.expression:value.argument;
    if(test.kind==="binary"&&comparators.has(test.op)&&test.left.kind==="identifier"&&refs.get(test.left)===home&&
      test.right.kind==="literal"&&typeof test.right.value==="number"&&Number.isFinite(test.right.value))return test;
  }
  type Item={edit:Update;test:Compare};
  const scalar=(i:Item)=>i.edit.value.kind==="literal"?i.edit.value.value as number:NaN;
  function packet(input:Item[],initialized:boolean,owner:LexicalBinding):boolean{
    if(input.length<3||input.length>9)return false;
    const home=owner.declaration.kind==="local"?owner.declaration.definition:undefined;
    const explicit=input[0]!.edit.nativeWrite,first=explicit??home;
    if(!first)return false;
    const p=system(first.prototypeId),anchored=p?.sites.get(p.mapping.get(first.pc)??first.pc);
    const idx=anchored===undefined?undefined:anchored+(explicit?0:1);
    if(!p||idx===undefined)return false;
    const ops=p.raw.instructions,end=idx+input.length*3,exit=ops[end],start=ops[idx];
    if(!exit||!start)return false;
    const firstPred=input[0]!.test,track=comparators.get(firstPred.op)!;
    const limit=firstPred.right.kind==="literal"?firstPred.right.value:undefined,oldLines=new Set<number>();
    let checkLine=0;
    for(const [n,{edit,test}] of input.entries()){
      const w=edit.nativeWrite,where=idx+n*3,[op,constant,pred]=ops.slice(where,where+3);
      if(!op||!constant||!pred||w&&(w.prototypeId!==first.prototypeId||w.register!==first.register||
         p.sites.get(p.mapping.get(w.pc)??w.pc)!==where)||op.opcode!==operators.get(edit.op)||
         op.a!==first.register||(n>0||!initialized)&&op.b!==op.a||test.op!==firstPred.op||test.right.kind!=="literal"||
         !Object.is(test.right.value,limit)||!Object.is(rawNumber(p.raw,where+1),limit)||
         constant.a===op.a||pred.opcode!==track.op||pred.a!==(track.reversed?constant.a:op.a)||
         pred.uses[1]!==(track.reversed?op.a:constant.a)||pred.jumpTarget!==exit.pc)return false;
      const k=p.raw.constants[op.constantIndex??-1],line=lineAt(p.raw,op.pc),t=lineAt(p.raw,pred.pc);
      if(k?.kind!=="number"||!Object.is(k.value,edit.value.kind==="literal"?edit.value.value:undefined)||
         !line||!t||t===line||n&&t!==checkLine||lineAt(p.raw,constant.pc)!==t)return false;
      checkLine=t;oldLines.add(line);
      if([op,constant,pred].some(x=>x!==start&&p.targets.get(x.pc)?.some(from=>from<start.pc||from>=exit.pc)))return false;
    }
    return oldLines.size<=2;
  }
  function delayedTable(s:Statement|undefined,first:Update,owner:LexicalBinding):s is Extract<Statement,{kind:"local"}>{
    if(s?.kind!=="local"||s.names.length!==1||s.names[0]===owner.name||s.values.length!==1||s.types?.some(Boolean))return false;
    const value=s.values[0],native=first.nativeWrite;
    if(value?.kind!=="table"||!native||value.allocationSite?.ownerProtoId!==native.prototypeId||
       !value.fields.length||value.fields.length>12)return false;
    const p=system(native.prototypeId),at=p?.sites.get(p.mapping.get(native.pc)??native.pc);
    const allocation=p?.sites.get(p.mapping.get(value.allocationSite.pc)??value.allocationSite.pc);
    if(!p||at===undefined||allocation===undefined||allocation>=at||at-allocation>26)return false;
    const op=p.raw.instructions[allocation]!;
    if(op.a!==value.allocationSite.register||op.opcode!==Opcode.DUPTABLE&&op.opcode!==Opcode.NEWTABLE)return false;
    if(first.target.kind==="identifier"&&s.names[0]===first.target.name)return false;
    const written:string[]=[];
    for(const step of p.raw.instructions.slice(allocation+1,at)){
      if(step.defs.includes(op.a))return false;
      if(!step.uses.includes(op.a))continue;
      const k=p.raw.constants[step.constantIndex??-1];
      if(step.opcode!==Opcode.SETTABLEKS||step.b!==op.a||step.a===op.a||k?.kind!=="string")return false;
      written.push(k.value);
    }
    if(op.opcode===Opcode.NEWTABLE&&(written.length!==value.fields.length||written.some((k,i)=>{
      const f=value.fields[i]!;
      return k!==(f.name??(f.key?.kind==="literal"?f.key.value:undefined));
    })))return false;
    return value.fields.every(f=>!f.list&&(f.name!==undefined&&!f.key||
        f.key?.kind==="literal"&&typeof f.key.value==="string")&&
      (f.value.kind==="literal"||f.value.kind==="identifier"&&
       refs.get(f.value)!==owner&&refs.get(f.value)?.captured===false&&!refs.get(f.value)?.writes.length));
  }
  type Helper={fn:Fn;line:number;kind:CompoundOperator;isolated?:Statement};
  function updateHelper(rows:Statement[],first:Update,owner:LexicalBinding):Helper|undefined{
    const home=owner.declaration;
    if(home.kind!=="local"||home.names.length!==1||home.values.length!==1||home.values[0]?.kind!=="literal"||
       typeof home.values[0].value!=="number"||!home.definition||!first.nativeWrite)return;
    const start=first.nativeWrite,p=system(start.prototypeId);
    if(!p||home.definition.prototypeId!==start.prototypeId||home.definition.register!==start.register)return;
    const beginning=p.sites.get(p.mapping.get(home.definition.pc)??home.definition.pc);
    const finish=p.sites.get(p.mapping.get(start.pc)??start.pc);
    if(beginning===undefined||finish===undefined||beginning>=finish||finish-beginning>23||
       !Object.is(rawNumber(p.raw,beginning),home.values[0].value))return;
    const registers=p.raw.instructions.slice(beginning+1,finish);
    if(registers.some(op=>op.defs.includes(start.register)||op.opcode===Opcode.CALL||op.jumpTarget!==undefined))return;
    const matches:Helper[]=[];
    for(const row of rows.slice(-6)){
      const inside=row.kind==="do"&&row.body.statements.length===1?row.body.statements[0]:undefined;
      const fn=row.kind==="function-decl"?row:inside?.kind==="function-decl"?inside:undefined;
      if(!fn||!fn.local||fn.isVararg||fn.params.length!==1||fn.body.statements.length!==2||
         fn.creationSite?.ownerProtoId!==start.prototypeId||
         spellings.get(fn.name)!==1||globals.has(fn.name))continue;
      const lexical=fnDecl.get(fn),[step,ret]=fn.body.statements;
      if(!lexical||lexical.writes.length||lexical.captured||inside&&lexical.reads.length||
         step?.kind!=="compound-assign"||step.value.kind!=="identifier"||
         refs.get(step.target)!==owner||refs.get(step.value)?.scope!==fn.body||
         refs.get(step.value)?.declarationIndex!==0||ret?.kind!=="return"||ret.values.length!==1||
         refs.get(ret.values[0]!)!==owner)continue;
      const at=p.sites.get(p.mapping.get(fn.creationSite.pc)??fn.creationSite.pc);
      const create=at===undefined?undefined:p.raw.instructions[at],capture=at===undefined?undefined:p.raw.instructions[at+1];
      if(at===undefined||at<=beginning||at>=finish||create?.opcode!==Opcode.NEWCLOSURE||
         capture?.opcode!==Opcode.CAPTURE||capture.capture?.type!==CaptureType.REF||
         capture.capture.source!==start.register||registers.filter(x=>x.capture?.type===CaptureType.REF&&x.capture.source===start.register).length!==1||
         p.targets.has(capture.pc))continue;
      const id=p.raw.childProtoIds[create.d],child=id===undefined?undefined:system(id);
      if(!child||child.raw.isVararg||child.raw.numParams!==1||child.raw.numUpvalues!==1||
         child.raw.instructions.length!==5)continue;
      const [before,arith,store,after,exit]=child.raw.instructions;
      if(before?.opcode!==Opcode.GETUPVAL||before.b!==0||!arith||arith.opcode!==writable.get(step.op)||
         arith.b!==before.a||arith.c!==0||store?.opcode!==Opcode.SETUPVAL||store.a!==arith.a||store.b!==0||
         after?.opcode!==Opcode.GETUPVAL||after.b!==0||exit?.opcode!==Opcode.RETURN||exit.a!==after.a||exit.b!==2)continue;
      const line=lineAt(child.raw,arith.pc);
      if(!line||lineAt(child.raw,store.pc)!==line)continue;
      if(inside&&rows.slice(rows.indexOf(row)+1).some(s=>{
        let collision=false;forEachIdentifier(s,k=>{if(k===fn.name)collision=true;});return collision;
      }))continue;
      matches.push({fn,line,kind:step.op,isolated:inside?row:undefined});
    }
    return matches.length===1?matches[0]:undefined;
  }
  function matchingHelper(item:{edit:Update},helper:Helper):boolean{
    const native=item.edit.nativeWrite;
    if(!native||item.edit.op!==helper.kind)return false;
    const p=system(native.prototypeId),pc=p?.mapping.get(native.pc)??native.pc;
    return !!p&&lineAt(p.raw,pc)===helper.line;
  }
  const builtinNames=new Set(Object.values(BUILTIN_NAMES));
  function consumeUpdate(rows:Statement[],helper:Helper,owner:LexicalBinding):Statement|undefined{
    if(rows.length!==3)return;
    const [seed,write,statement]=rows;
    const value=statement?.kind==="expression-stmt"?statement.expression:undefined;
    if(seed?.kind!=="local"||seed.names.length!==1||seed.values.length!==1||
       seed.values[0]?.kind!=="identifier"||refs.get(seed.values[0])!==owner||!seed.definition||
       !update(write)||refs.get(write.target)!==owner||!matchingHelper({edit:write},helper)||
       value?.kind!=="call"||value.callee.kind!=="identifier"||refs.has(value.callee)||
       builtinNames.has(value.callee.name)||value.preserveBoundary||value.open||!value.evaluation||
       value.args.length<2||refs.get(value.args.at(-1)!)!==owner)return;
    const hold=decl.get(seed),kept=hold?.reads.length===1?hold.reads[0]:undefined,site=write.nativeWrite!;
    if(!hold||!kept||hold.captured||hold.writes.length||kept.statement!==statement||
       seed.definition.prototypeId!==site.prototypeId||value.evaluation.ownerProtoId!==site.prototypeId)return;
    const pos=value.args.indexOf(kept.node);
    if(pos<0||pos===value.args.length-1||!value.args.slice(0,-1).every((e,i)=>
       i===pos||e.kind==="literal"||e.kind==="identifier"&&refs.get(e)!==owner&&refs.get(e)?.captured===false))return;
    const p=system(site.prototypeId),ops=p?.raw.instructions;
    const wi=p?.sites.get(p.mapping.get(site.pc)??site.pc),set=p?.sites.get(p.mapping.get(seed.definition.pc)??seed.definition.pc);
    const at=p?.sites.get(p.mapping.get(value.evaluation.pc)??value.evaluation.pc);
    const origin=value.evaluation.operandPcs[0],callee=origin===undefined||origin===null?undefined:
      p?.sites.get(p.mapping.get(origin)??origin);
    if(!p||!ops||set===undefined||wi===undefined||at===undefined||callee===undefined||
       set+1!==wi||wi+2!==at||callee>=set||set-callee>8)return;
    const phys=ops[at]!,capture=ops[set]!,result=ops[wi+1]!,getter=ops[callee]!;
    const symbol=p.raw.constants[getter.constantIndex??-1];
    if(phys.opcode!==Opcode.CALL||phys.b!==value.args.length+1||phys.c!==1||
       getter.opcode!==Opcode.GETIMPORT||getter.a!==phys.a||symbol?.kind!=="import"||
       symbol.path.length!==1||symbol.path[0]!==value.callee.name||
       capture.opcode!==Opcode.MOVE||capture.a!==phys.a+pos+1||capture.a!==seed.definition.register||capture.b!==site.register||
       result.opcode!==Opcode.MOVE||result.b!==site.register||result.a!==phys.a+value.args.length||
       ops.slice(set,at+1).some(op=>p.targets.has(op.pc)))return;
    const newArgs=value.args.map((e,i):Expression=>{
      if(i===pos)return seed.values[0]!;
      return i===value.args.length-1?{kind:"paren",expression:{kind:"call",callee:ident(helper.fn.name),args:[write.value],open:false}}:e;
    });
    return {kind:"expression-stmt",expression:{...value,args:newArgs}};
  }
  let restored=0,requiresOptimization2=false;
  const b=rewriteBlocks(ast.body,body=>{
    const out:Statement[]=[];
    let edited=false;
    for(let n=0;n<body.statements.length;n++){
      const source=body.statements[n]!;
      let before=body.statements[n+1],bridge:Statement|undefined;
      let first:Update|undefined=update(source)?source:undefined,prefix:Statement|undefined;
      let owner=first?refs.get(first.target):undefined;
      if(!first&&source.kind==="local"&&source.names.length===1&&source.values.length===1&&!source.types?.some(Boolean)&&source.definition){
        const e=source.values[0]!,native=source.definition;
        if(e.kind==="binary"&&operators.has(e.op as CompoundOperator)&&e.left.kind==="identifier"&&refs.get(e.left)&&
           e.right.kind==="literal"&&typeof e.right.value==="number"&&Number.isFinite(e.right.value)){
          owner=decl.get(source);
          first={kind:"compound-assign",target:ident(source.names[0]!),op:e.op as CompoundOperator,value:e.right,
            nativeWrite:{prototypeId:native.prototypeId,pc:native.pc,register:native.register}};
          prefix={...source,values:[e.left],definition:undefined};
        }
      }
      if(owner&&first&&!prefix&&delayedTable(before,first,owner)&&body.statements[n+2]?.kind==="if"){
        bridge=before;before=body.statements[n+2];
      }
      if(restored>=22||!owner||!first||before?.kind!=="if"||before.branches.length||before.alternate){out.push(source);continue;}
      const items:Item[]=[];
      function unroll(s:Update,t:Statement|undefined,depth:number):boolean{
        if(depth>9||(depth!==0||!prefix)&&refs.get(s.target)!==owner)return false;
        if(t?.kind==="if"&&!t.branches.length&&!t.alternate&&t.consequent.statements.length===2){
          const test=condition(t.test,owner!),[next,child]=t.consequent.statements;
          if(!test||!update(next))return false;
          items.push({edit:s,test});return unroll(next,child,depth+1);
        }
        if(t?.kind!=="local"||t.names.length!==1||t.values.length!==1)return false;
        const scratch=decl.get(t),test=condition(t.values[0]!,owner!);
        if(!scratch||scratch.captured||scratch.reads.length||scratch.writes.length||!test)return false;
        items.push({edit:s,test});return true;
      }
      if(!unroll(first,before,0)||!packet(items,!!prefix,owner)){out.push(source);continue;}
      const index=fresh.reserve("i"),id=()=>ident(index),helper=prefix?undefined:updateHelper(out,first,owner);
      let invoking=false;
      // Exact affine correspondence, not reconstruction from a guessed
      // literal. For two alternating opcodes prove each selected sequence
      // independently; an isolated operand remains its original constant.
      function pattern(entries:Item[],at:number,step:number):Statement|undefined{
        if(!entries.length||entries.some(e=>e.edit.op!==entries[0]!.edit.op))return;
        let value=entries[0]!.edit.value;
        if(!entries.every(q=>Object.is(scalar(q),scalar(entries[0]!)))){
          if(entries.length<2||!entries.every((q,j)=>Object.is(scalar(q),at+step*j)))return;
          value=id();
        }
        if(helper&&entries.every(e=>matchingHelper(e,helper))){
          invoking=true;
          if(entries.every((e,j)=>Object.is(scalar(e),at+j*step)))value=id();
          return {kind:"expression-stmt",expression:{kind:"call",callee:ident(helper.fn.name),args:[value],open:false}};
        }
        return {...entries[0]!.edit,value,nativeWrite:undefined};
      }
      const one=pattern(items,1,1);
      let bodyUpdate:Statement|undefined=one;
      if(!one){
        const odd=pattern(items.filter((_,j)=>j%2===0),1,2),even=pattern(items.filter((_,j)=>j%2===1),2,2);
        if(odd&&even)bodyUpdate={kind:"if",test:{kind:"binary",op:"==",
          left:{kind:"binary",op:"%",left:id(),right:lit(2)},right:lit(0)},
          consequent:block([even]),branches:[],alternate:block([odd])};
      }
      if(!bodyUpdate){out.push(source);continue;}
      if(invoking&&helper){
        requiresOptimization2=true;
        if(helper.isolated){
          const prior=out.indexOf(helper.isolated);
          if(prior>=0)out[prior]=helper.fn;
        }
      }
      if(bridge)out.push(bridge);
      if(prefix)out.push(prefix);
      out.push({kind:"numeric-for",name:index,start:lit(1),stop:lit(items.length),
        body:block([bodyUpdate,{kind:"if",test:items[0]!.test,consequent:block([{kind:"break"}]),branches:[]}])});
      restored++;edited=true;n+=bridge?2:1;
      if(invoking&&helper){
        const after=body.statements[n+1];
        const nested=after?.kind==="do"?consumeUpdate(after.body.statements,helper,owner):undefined;
        const direct=nested?undefined:consumeUpdate(body.statements.slice(n+1,n+4),helper,owner);
        if(nested||direct){out.push(nested??direct!);n+=nested?1:3;}
      }
    }
    return edited?{...body,statements:out}:body;
  });
  return b===ast.body?none:{ast:{...ast,body:b},requiresOptimization2};
}
