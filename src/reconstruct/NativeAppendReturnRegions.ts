import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {countIdentifier,mapStatementBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Store=Extract<Statement,{kind:"assign"}>;
type Fn=Extract<Statement,{kind:"function-decl"}>;
const transparent=(e:Expression):Expression=>e.kind==="paren"?transparent(e.expression):e;
const literal=(p:Prototype,index:number)=>p.constants[index];
const noEnv=new Set(["getfenv","setfenv","debug","require","_G"]);

/** Recover a tiny native append-and-forward function only where both the
 * actual append packet and its scalar forwarding MOVE survive. Length and
 * write may invoke user code; neither is a pure operation. */
export function recoverNativeAppendReturnRegions(ast:Chunk,mod:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const unchanged={ast,requiresOptimization2:false},main=mod.prototypes[mod.mainProtoId],raw=main&&normalizationSource(main);
  if(!main||!raw?.lineInfo||raw.maxStackSize>90||raw.instructions.length>20_000)return unchanged;
  const {bindings,globals}=analyzeBindings(ast.body);
  if([...noEnv].some(n=>globals.has(n))||rewriteRegisterCount(bindings,ast.body)>110)return unchanged;
  const refs=new Map<Expression,LexicalBinding|null>(),declarations=new Map<object,LexicalBinding[]>(),counts=new Map<string,number>();
  for(const b of bindings){
    counts.set(b.name,(counts.get(b.name)??0)+1);
    const group=declarations.get(b.declaration)??[];group.push(b);declarations.set(b.declaration,group);
    for(const ref of [...b.reads,...b.writes])refs.set(ref.node,refs.has(ref.node)&&refs.get(ref.node)!==b?null:b);
  }
  const sites=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
  const originalPc=new Map(main.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const incoming=new Map<number,number[]>();
  for(const op of raw.instructions)if(op.jumpTarget!==undefined){
    const group=incoming.get(op.jumpTarget)??[];group.push(op.pc);incoming.set(op.jumpTarget,group);
  }
  function append(s:Statement|undefined){
    if(s?.kind!=="assign"||s.targets.length!==1||s.values.length!==1)return;
    const target=s.targets[0]!;
    if(target.kind!=="index"||target.table.kind!=="identifier")return;
    const table=refs.get(target.table),key=transparent(target.key);
    if(!table||key.kind!=="binary"||key.op!=="+"||
       key.right.kind!=="literal"||key.right.value!==1)return;
    const length=transparent(key.left);
    if(length.kind!=="unary"||length.op!=="#"||refs.get(length.argument)!==table)return;
    return {table,input:transparent(s.values[0]!)};
  }
  type Helper={name:string;table:LexicalBinding;register:number;writeLine:number;returnLine:number;fn:Fn};
  function helper(fn:Fn):Helper|undefined{
    if(!fn.local||fn.isVararg||fn.params.length!==2||counts.get(fn.name)!==1||
       fn.creationSite?.ownerProtoId!==main!.id||fn.body.statements.length!==2)return;
    const bind=declarations.get(fn)??[],owner=bind.find(b=>b.scope===ast.body);
    const params=bind.filter(b=>b.scope===fn.body&&b.declarationIndex!==undefined);
    const a=params.find(b=>b.declarationIndex===0),b=params.find(b=>b.declarationIndex===1);
    if(!owner||owner.writes.length||owner.captured||!a||!b||a.captured||b.captured||
       a.writes.length||b.writes.length)return;
    const [s,r]=fn.body.statements,match=append(s),table=match?.table;
    if(!match||refs.get(match.input)!==a||r?.kind!=="return"||r.values.length!==1||refs.get(r.values[0]!)!==b||
       !table||table.scope!==ast.body||table.writes.length||!table.captured||table.declaration.kind!=="local")return;
    const p=s?.kind==="assign"?s.nativeTableStore:undefined;
    const row=sites.get(originalPc.get(fn.creationSite.pc)??-1);
    if(row===undefined)return;
    const create=raw!.instructions[row]!,cap=raw!.instructions[row+1];
    const k=literal(raw!,create.d);
    const id=create.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[create.d]:
      create.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    const norm=mod.prototypes[id??-1],child=norm&&normalizationSource(norm);
    if(!child?.lineInfo||child.isVararg||child.numParams!==2||child.numUpvalues!==1||child.instructions.length!==6||
       p?.prototypeId!==child.id||cap?.capture?.type!==CaptureType.VAL)return;
    const init=table.declaration.values[table.declarationIndex??-1],origin=table.declaration.definition;
    const reg=origin?.prototypeId===main!.id?origin.register:
      init?.kind==="table"&&init.allocationSite?.ownerProtoId===main!.id?init.allocationSite.register:undefined;
    if(reg===undefined||cap.capture.source!==reg)return;
    const [source,forLength,len,plus,set,ret]=child.instructions;
    if(source?.opcode!==Opcode.GETUPVAL||source.b!==0||forLength?.opcode!==Opcode.GETUPVAL||forLength.b!==0||
       len?.opcode!==Opcode.LENGTH||len.b!==forLength.a||plus?.opcode!==Opcode.ADDK||plus.b!==len.a||
       set?.opcode!==Opcode.SETTABLE||set.pc!==p.pc||set.a!==0||set.b!==source.a||set.c!==plus.a||
       ret?.opcode!==Opcode.RETURN||ret.a!==1||ret.b!==2)return;
    const k1=literal(child,plus.constantIndex??-1),writeLine=lineAt(child,set.pc),returnLine=lineAt(child,ret.pc);
    if(k1?.kind!=="number"||k1.value!==1||!writeLine||!returnLine||writeLine===returnLine||
       child.instructions.slice(0,-1).some(op=>op.jumpTarget!==undefined||lineAt(child,op.pc)!==writeLine))return;
    return {name:fn.name,table,register:reg,writeLine,returnLine,fn};
  }
  const root=new Map(ast.body.statements.map((s,index)=>[s,index]));
  const helpers=ast.body.statements.flatMap(s=>{
    const h=s.kind==="function-decl"?helper(s):undefined;
    return h?[h]:[];
  });
  if(!helpers.length)return unchanged;
  let edits=0;
  const stable=(e:Expression)=>{
    e=transparent(e);
    if(e.kind==="literal")return true;
    const b=e.kind==="identifier"?refs.get(e):undefined;
    return !!b&&!b.writes.length&&!b.captured;
  };
  const sameLiteral=(o:Prototype["instructions"][number],e:Expression):boolean=>{
    if(e.kind!=="literal")return false;
    switch(o.opcode){
      case Opcode.LOADN:return Object.is(e.value,o.d);
      case Opcode.LOADNIL:return e.value===null;
      case Opcode.LOADB:return o.c===0&&e.value===(o.b!==0);
      case Opcode.LOADK:case Opcode.LOADKX:{
        const k=literal(raw,o.constantIndex??-1);
        return k?.kind==="string"||k?.kind==="number"||k?.kind==="boolean"?Object.is(e.value,k.value):k?.kind==="nil"&&e.value===null;
      }
      default:return false;
    }
  };
  /** A native O2 append helper may be inlined directly into a table
   * operand. Recover the literal return only when its original line,
   * exact LOAD destination, ordered store and captured receiver agree.
   * All literal field effects are proven together; no keyed store or
   * producer is moved across a SETLIST or the constructor's open tail. */
  function appendConstructor(s:Statement,out:Statement[],position:number,scope:Block):{row:Statement;after:Statement[]}|undefined{
    if(s.kind!=="local"||s.names.length!==1||s.values.length!==1)return;
    const table=s.values[0]!;
    if(table.kind!=="table"||!table.allocationSite||table.allocationSite.ownerProtoId!==main!.id||
       table.fields.length<2||table.fields.length>32)return;
    const tailRef=table.fields.at(-1)!.value,bind=refs.get(tailRef),decl=bind?.declaration;
    const staged=tailRef.kind==="identifier"&&bind?.scope===scope&&!bind.captured&&!bind.writes.length&&
      bind.reads.length===1&&decl?.kind==="local"&&decl.names.length===1&&decl.values.length===1&&
      !decl.debugDeclaration&&!decl.definition?.debugName?decl:undefined;
    const tail=transparent(staged?.values[0]??tailRef);
    const tailCall=tail.kind==="call"||tail.kind==="method-call"?tail:undefined;
    const literalCount=table.fields.length-(tailCall?1:0);
    if(literalCount<2||table.fields.slice(0,literalCount).some(f=>f.value.kind!=="literal"))return;
    const start=sites.get(originalPc.get(table.allocationSite.pc)??-1),reg=table.allocationSite.register;
    if(start===undefined||raw!.instructions[start]?.opcode!==Opcode.NEWTABLE||raw!.instructions[start]?.a!==reg)return;
    const ops=raw!.instructions,after:Statement[]=[];
    let right=out.length;
    if(staged){
      const site=tailCall?.evaluation?.ownerProtoId===main!.id?sites.get(originalPc.get(tailCall.evaluation.pc)??-1):undefined;
      const native=site===undefined?undefined:ops[site];
      if(!native||site===undefined||native.opcode!==Opcode.CALL||native.c!==2)return;
      const bridge=ops[site+1],end=site+(bridge?.opcode===Opcode.MOVE&&bridge.b===native.a?2:1);
      if(ops[end]?.opcode!==Opcode.SETLIST||ops[end]?.c!==2||ops[end]?.a!==reg)return;
      let upper=end+66;
      while(right>0&&after.length<3){
        const output=out[right-1]!;
        if(output.kind!=="expression-stmt"||countIdentifier(output.expression,s.names[0]!))break;
        const e=transparent(output.expression),ev=(e.kind==="call"||e.kind==="method-call")&&e.evaluation;
        const found=ev&&ev.ownerProtoId===main!.id?sites.get(originalPc.get(ev.pc)??-1):undefined;
        if(found===undefined||found<=end||found>=upper||ops[found]?.opcode!==Opcode.CALL||ops[found]?.c!==1)break;
        after.unshift(output);right--;upper=found;
      }
      if(out[right-1]!==staged)return;
      right--;
    }
    if(right<literalCount)return;
    const prefix=right-literalCount;
    let cursor=start+1,offset=1,pending:number[]=[];
    const appendOps=new Set<number>(),final=new Set<number>(),writes=new Set<number>(),fields=[...table.fields];
    const laneClaims:Array<{register:number;pc:number}>=[];
    function keyMatches(field:typeof fields[number],op:typeof ops[number],begin:number,index:number):boolean{
      const key=field.key?.kind==="literal"&&!field.list?field.key.value:field.name;
      if(key===undefined||!(typeof key==="number"||typeof key==="string"))return false;
      if(op.opcode===Opcode.SETTABLEN)return key===op.c+1;
      if(op.opcode===Opcode.SETTABLEKS){
        const k=raw!.constants[op.constantIndex??-1];return k?.kind==="string"&&k.value===key;
      }
      if(op.opcode!==Opcode.SETTABLE)return false;
      for(let i=index-1;i>=begin;i--)if(ops[i]!.defs.includes(op.c))
        return sameLiteral(ops[i]!,{kind:"literal",value:key});
      return false;
    }
    function flush(i:number):boolean{
      const x=ops[i];
      if(!x||incoming.has(x.pc)||x.opcode!==Opcode.SETLIST||x.a!==reg||x.aux!==offset||x.c!==pending.length+1||
         !pending.length||pending.length>16||pending.some((r,q)=>r!==x.b+q))return false;
      final.add(i);offset+=pending.length;pending=[];laneClaims.length=0;return true;
    }
    for(let i=0;i<literalCount;i++){
      const field=fields[i]!,part=out[prefix+i]!,item=append(part);
      const lineOrigin=part.kind==="assign"&&part.nativeTableStore?.prototypeId===main!.id?part.nativeTableStore.pc:undefined;
      const hit=lineOrigin===undefined?undefined:sites.get(lineOrigin);
      if(!item||!stable(item.input)||hit===undefined||hit<cursor||hit-cursor>8||hit-start>240)return;
      const write=ops[hit]!,len=ops[hit-3],plus=ops[hit-2],input=ops[hit-1],value=ops[hit+1];
      if(!len||!plus||!input||!value||write.opcode!==Opcode.SETTABLE||write.b===reg||
         incoming.has(write.pc)||incoming.has(value.pc)||
         len.opcode!==Opcode.LENGTH||len.b!==write.b||plus.opcode!==Opcode.ADDK||plus.b!==len.a||
         plus.a!==write.c||input.a!==write.a||!sameLiteral(input,item.input)||!sameLiteral(value,field.value)||
         value.a===reg||laneClaims.some(l=>l.register===value.a)||
         (raw!.constants[plus.constantIndex??-1]?.kind!=="number")||
         (raw!.constants[plus.constantIndex??-1] as {value?:unknown}).value!==1)return;
      const left=field.name!==undefined||field.key!==undefined&&!field.list;
      if(left&&pending.length){if(!flush(cursor))return;cursor++;}
      if(hit-3<cursor||hit-3>cursor+1||hit-3===cursor+1&&!left)return;
      const selected=helpers.filter(h=>(root.get(h.fn)??Infinity)<position&&h.table===item.table&&h.register===write.b&&
        [len,plus,input,write].every(op=>lineAt(raw!,op.pc)===h.writeLine)&&lineAt(raw!,value.pc)===h.returnLine);
      if(selected.length!==1)return;
      let next=hit+2;
      if(left){
        const pair=ops[next];
        if(!pair||pair.b!==reg||pair.a!==value.a||!keyMatches(field,pair,cursor,next))return;
        final.add(next++);
      }else{
        pending.push(value.a);laneClaims.push({register:value.a,pc:value.pc});
      }
      if(hit-3===cursor+1){
        const key=ops[cursor]!;
        if(!left||key.defs.length!==1||!sameLiteral(key,field.key??{kind:"literal",value:field.name??""}))return;
      }
      for(let q=cursor;q<next;q++){
        const op=ops[q]!;
        if(incoming.has(op.pc)||op.jumpTarget!==undefined||(!final.has(q)&&(op.uses.includes(reg)||op.defs.includes(reg)))||
           q!==hit+1&&laneClaims.some(l=>l.pc<op.pc&&op.defs.includes(l.register)))return;
        appendOps.add(q);
      }
      writes.add(write.pc);
      fields[i]={...field,value:{kind:"call",callee:ident(selected[0]!.name),args:[item.input,field.value],open:false,
        nativeRestoredAppend:{prototypeId:main!.id,writePc:write.pc,copyPc:value.pc}}};
      cursor=next;
    }
    if(tailCall){
      if(pending.length){if(!flush(cursor))return;cursor++;}
      const site=tailCall.evaluation?.ownerProtoId===main!.id?
        sites.get(originalPc.get(tailCall.evaluation.pc)??-1):undefined;
      const native=site===undefined?undefined:ops[site];
      if(site===undefined||site<cursor||site-cursor>24||!native||native.opcode!==Opcode.CALL||
         table.fields.at(-1)!.name!==undefined||table.fields.at(-1)!.key!==undefined&&!table.fields.at(-1)!.list)return;
      let q=site+1;
      const move=ops[q],bridge=native.c===2&&move?.opcode===Opcode.MOVE&&move.b===native.a?move:undefined;
      if(bridge)q++;
      const flushTail=ops[q];
      if(!flushTail||incoming.has(flushTail.pc)||flushTail.opcode!==Opcode.SETLIST||flushTail.a!==reg||flushTail.aux!==offset||
         flushTail.b!==(bridge?.a??native.a)||
         (native.c===0?flushTail.c!==0||tail.kind!=="call"||!tail.nativeOpenResults:native.c!==2||flushTail.c!==2))return;
      for(let i=cursor;i<q;i++){
        const op=ops[i]!;
        if(incoming.has(op.pc)||op.jumpTarget!==undefined||op.defs.includes(reg)||op.uses.includes(reg)||
           i!==site&&op.opcode===Opcode.CALL)return;
      }
      if(staged){
        if(native.c!==2)return;
        const value=staged.values[0]!;
        fields[fields.length-1]={...fields.at(-1)!,value:value.kind==="paren"?value:{kind:"paren",expression:value}};
      }
    }else if(pending.length&&!flush(cursor))return;
    if(writes.size!==literalCount||appendOps.size<literalCount*5)return;
    out.length=prefix;
    return {row:{...s,values:[{...table,fields}]},after};
  }
  function visit(block:Block,owner:number|undefined):Block{
    const out:Statement[]=[];
    for(let i=0;i<block.statements.length;i++){
      const s=block.statements[i]!,next=block.statements[i+1],position=owner??root.get(s)??-1;
      const nested=()=>s.kind==="function-decl"?s:mapStatementBlocks(s,inner=>visit(inner,position));
      const constructor=edits<40?appendConstructor(s,out,position,block):undefined;
      if(constructor){out.push(constructor.row,...constructor.after);edits++;continue;}
      const row=s.kind==="assign"&&s.nativeTableStore?.prototypeId===main!.id?sites.get(s.nativeTableStore.pc):undefined;
      if(edits>=40||row===undefined||row<2||!next){out.push(nested());continue;}
      const actual=append(s),store=raw!.instructions[row]!,copy=raw!.instructions[row+1];
      if(!actual||store.opcode!==Opcode.SETTABLE||copy?.opcode!==Opcode.MOVE||incoming.has(store.pc)||
         incoming.has(copy.pc)||!stable(actual.input)){out.push(nested());continue;}
      const gap=next.kind==="local"&&next.names.length===1&&!next.values.length?next:undefined;
      const consumer=gap?block.statements[i+2]:next;
      const guard=consumer?.kind==="if";
      const operand=consumer?.kind==="local"&&consumer.names.length===1&&consumer.values.length===1?consumer.values[0]:
        consumer?.kind==="assign"&&consumer.targets.length===1&&consumer.targets[0]?.kind==="identifier"&&consumer.values.length===1?consumer.values[0]:
        guard?consumer.test:undefined;
      const value=operand&&transparent(operand);
      const inverted=value?.kind==="unary"&&value.op==="not";
      const actualValue=inverted?transparent(value.argument):value;
      const successor=raw!.instructions[row+2];
      if(!actualValue||!stable(actualValue)||gap&&!guard||
         guard&&(!successor||successor.opcode!==Opcode.JUMPIF&&successor.opcode!==Opcode.JUMPIFNOT||
           successor.a!==copy.a||incoming.has(successor.pc))||
         inverted&&!guard&&(!successor||successor.opcode!==Opcode.NOT||successor.b!==copy.a||incoming.has(successor.pc))){
        out.push(nested());continue;
      }
      if(gap&&[actual.input,actualValue].some(e=>e.kind==="identifier"&&gap.names.includes(e.name))||
         gap&&gap.names.includes(actual.table.name)){out.push(nested());continue;}
      const maybeLoad=raw!.instructions[row-1]!;
      const load=maybeLoad.a===store.a&&sameLiteral(maybeLoad,actual.input)?maybeLoad:undefined;
      const add=raw!.instructions[row-(load?2:1)]!;
      const len=raw!.instructions[row-(load?3:2)];
      const k=literal(raw!,add.constantIndex??-1);
      if(!len||len.opcode!==Opcode.LENGTH||len.b!==store.b||add.opcode!==Opcode.ADDK||
         add.a!==store.c||add.b!==len.a||k?.kind!=="number"||k.value!==1||
         (actual.input.kind==="literal")!==!!load||
         incoming.has(add.pc)||!!load&&incoming.has(load.pc)||
         copy.b===len.a||copy.b===add.a||!!load&&copy.b===load.a){
        out.push(nested());continue;
      }
      const lines=[len,add,...(load?[load]:[]),store].map(op=>lineAt(raw!,op.pc));
      const selected=helpers.filter(h=>(root.get(h.fn)??Infinity)<position&&h.table===actual.table&&
        h.register===store.b&&lines.every(line=>line===h.writeLine)&&lineAt(raw!,copy.pc)===h.returnLine);
      if(selected.length!==1){out.push(nested());continue;}
      // The copy's actual identifier must be the same physical value when
      // its original owner is still visible in any debug lane.
      const e=actualValue,b=refs.get(e),decl=b?.declaration;
      const debug=raw!.locals.filter(l=>l.register===copy.b&&l.startPc<=copy.pc&&l.endPc>copy.pc);
      if(decl?.kind==="local"&&decl.names.length===1&&decl.definition&&decl.definition.register!==copy.b||
         debug.length>0&&e.kind==="identifier"&&!debug.some(local=>local.name===b?.name)&&
         !(decl?.kind==="local"&&decl.definition?.register===copy.b)){
        out.push(nested());continue;
      }
      const restored:Expression={kind:"call",callee:ident(selected[0]!.name),args:[actual.input,e],open:false,
        nativeRestoredAppend:{prototypeId:main!.id,writePc:store.pc,copyPc:copy.pc}};
      const written:Expression=inverted?{kind:"unary",op:"not",argument:restored}:restored;
      if(gap)out.push(gap);
      if(consumer?.kind==="if")out.push({...consumer,test:written,
        consequent:visit(consumer.consequent,position),
        branches:consumer.branches.map(a=>({...a,body:visit(a.body,position)})),
        alternate:consumer.alternate&&visit(consumer.alternate,position)});
      else if(consumer?.kind==="local"||consumer?.kind==="assign")out.push({...consumer,values:[written]});
      else throw Error("unrecognized native scalar append consumer");
      i+=gap?2:1;edits++;
    }
    return out.length===block.statements.length&&out.every((s,i)=>s===block.statements[i])?block:{...block,statements:out};
  }
  const body=visit(ast.body,undefined);
  return edits?{ast:{...ast,body},requiresOptimization2:true}:unchanged;
}
