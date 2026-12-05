import {analyzeBindings,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Chunk,type Expression,type FunctionDeclaration,type Statement} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';
import type {DecodedInstruction} from '../decode/DecodedInstruction.js';

type Call=Extract<Expression,{kind:'call'}>;
type Local=Extract<Statement,{kind:'local'}>;

interface Counter {fn:string;state:LexicalBinding;reg:number;delta:number;updateLine:number;returnLine:number;created:number}
const numericOps=new Map<string,Op>([
  ['+',Op.ADD],['-',Op.SUB],['*',Op.MUL],['/',Op.DIV],['//',Op.IDIV],['%',Op.MOD],['^',Op.POW],
]);
const numeric=(e:Expression|undefined):e is Extract<Expression,{kind:'literal'}> & {value:number}=>
  e?.kind==='literal'&&typeof e.value==='number'&&Number.isFinite(e.value);

/** Recover an expanded captured-cell call only in a stock scalar argument
 * packet. The before/write/result/after order is native evidence, not an
 * inference from two uses of the same reconstructed register. */
export function recoverNativeCapturedArgumentPackets(ast:Chunk,module:BytecodeModule):Chunk {
  const root=module.prototypes[module.mainProtoId];
  if(!root?.lineInfo||root.instructions.length>18000||ast.body.statements.length>3000||
     !module.prototypes.some(p=>p.numParams===0&&p.numUpvalues===1&&p.instructions.length===5&&p.instructions[1]?.opcode===Op.ADDK))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>(),defs=new Map<object,LexicalBinding[]>(),nameCounts=new Map<string,number>();
  const ambiguous=new Set<object>();
  for(const b of bindings){
    for(const ref of [...b.reads,...b.writes]){
      if(owners.has(ref.node)&&owners.get(ref.node)!==b)ambiguous.add(ref.node);
      owners.set(ref.node,b);
    }
    const ds=defs.get(b.declaration)??[];ds.push(b);defs.set(b.declaration,ds);
    nameCounts.set(b.name,(nameCounts.get(b.name)??0)+1);
  }
  for(const n of ambiguous)owners.delete(n);
  const idx=new Map(root.instructions.map((ins,j)=>[ins.pc,j]));
  let budget=35000;
  function findCounter(s:FunctionDeclaration):Counter|undefined {
    if(!s.local||s.params.length||s.isVararg||globals.has(s.name)||nameCounts.get(s.name)!==1||
       s.creationSite?.ownerProtoId!==root!.id||s.body.statements.length!==2)return;
    const b=defs.get(s)?.[0], [write,reply]=s.body.statements;
    if(!b||b.scope!==ast.body||b.reads.length||b.writes.length||b.captured||
      write?.kind!=='compound-assign'||write.op!=='+'||!numeric(write.value)||
      write.target.kind!=='identifier'||reply?.kind!=='return'||reply.values.length!==1)return;
    const state=owners.get(write.target),orig=state?.declaration;
    if(!state||!state.captured||state.scope!==ast.body||orig?.kind!=='local'||
       owners.get(reply.values[0]!)!==state||!numeric(orig.values[state.declarationIndex!]))return;
    if(!state.writes.every(ref=>{
      if(--budget<0)return false;
      const w=ref.statement;
      return w.kind==='compound-assign'&&w.target===ref.node&&w.op==='+'&&numeric(w.value)||
        w.kind==='assign'&&w.targets.length===1&&w.targets[0]===ref.node&&w.values.length===1&&numeric(w.values[0]);
    }))return;
    const n=idx.get(s.creationSite.pc)??-1,create=root!.instructions[n],cap=root!.instructions[n+1];
    if(create?.opcode!==Op.NEWCLOSURE||cap?.opcode!==Op.CAPTURE||cap.a!==1)return;
    const child=module.prototypes[root!.childProtoIds[create.d]!];
    if(!child?.lineInfo||child.numParams||child.isVararg||child.numUpvalues!==1||child.instructions.length!==5)return;
    const [get,add,store,read,ret]=child.instructions, k=child.constants[add!.constantIndex??add!.c];
    if(get!.opcode!==Op.GETUPVAL||get!.b!==0||add!.opcode!==Op.ADDK||add!.b!==get!.a||
      k?.kind!=='number'||!Object.is(k.value,write.value.value)||store!.opcode!==Op.SETUPVAL||
      store!.b!==0||store!.a!==add!.a||read!.opcode!==Op.GETUPVAL||read!.b!==0||
      ret!.opcode!==Op.RETURN||ret!.a!==read!.a||ret!.b!==2)return;
    const updateLine=lineAt(child,add!.pc),returnLine=lineAt(child,read!.pc);
    if(updateLine===undefined||returnLine===undefined||updateLine===returnLine||
       lineAt(child,store!.pc)!==updateLine||lineAt(child,ret!.pc)!==returnLine)return;
    return {fn:s.name,state,reg:cap.b,delta:k.value,updateLine,returnLine,created:create.pc};
  }
  const noOutsideJump=new Set(root.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  function lookup(ins:DecodedInstruction|undefined,local:Local,reg:number,line:number):Expression|undefined {
    const v=local.values[0],b=defs.get(local)?.[0];
    if(local.names.length!==1||local.values.length!==1||local.debugDeclaration||!v||v.kind!=='identifier'||owners.has(v)||
       ambiguous.has(v)||!b||b.writes.length||b.reads.length!==1||b.captured||
       ins?.opcode!==Op.GETIMPORT||ins.a!==reg||lineAt(root!,ins.pc)!==line)return;
    const k=root!.constants[ins.d];
    if(k?.kind!=='import'||k.path.length!==1||k.path[0]!==v.name)return;
    // This is the native staged callee slot, not a declared source local
    // that merely happens to be an imported value.
    if(root!.locals.some(l=>l.register===reg&&l.startPc<=ins.pc&&l.endPc>ins.pc))return;
    return v;
  }
  function packet(c:Call|Extract<Expression,{kind:'method-call'}>,before:LexicalBinding,counter:Counter,
    offset:number, sourceLine?:number):{start:number;native:DecodedInstruction;args:Expression[]}|undefined {
    const method=c.kind==='method-call', extra=method?1:0;
    if(!method)sourceLine=c.nativeSourceLine;
    if(c.open||c.args.length!==offset+3||c.evaluation?.ownerProtoId!==root!.id||sourceLine===undefined)return;
    const args=c.args;
    if(owners.get(args[offset]!)!==before||owners.get(args[offset+1]!)!==counter.state||
       owners.get(args[offset+2]!)!==counter.state)return;
    const j=idx.get(c.evaluation.pc)??-1,native=root!.instructions[j];
    if(native?.opcode!==Op.CALL||native.pc<=counter.created||native.b!==args.length+1+extra||
       lineAt(root!,native.pc)!==sourceLine)return;
    const at=j-4-extra, p=root!.instructions[at],a=root!.instructions[at+1],ret=root!.instructions[at+2],tail=root!.instructions[at+3];
    const slot=native.a+offset+1+extra;
    for(const [i,d,line] of [[p,slot,sourceLine],[ret,slot+1,counter.returnLine],[tail,slot+2,sourceLine]] as const){
      if(i?.opcode!==Op.MOVE||i.a!==d||i.b!==counter.reg||lineAt(root!,i.pc)!==line||noOutsideJump.has(i.pc))return;
    }
    if(a?.opcode!==Op.ADDK||a.a!==counter.reg||a.b!==counter.reg||
       lineAt(root!,a.pc)!==counter.updateLine||noOutsideJump.has(a.pc)||noOutsideJump.has(native.pc))return;
    const k=root!.constants[a.constantIndex??a.c];
    if(k?.kind!=='number'||!Object.is(k.value,counter.delta))return;
    return {start:at,native,args:[...args.slice(0,offset),ident(counter.state.name),
      {kind:'call',callee:ident(counter.fn),args:[],open:false},args[offset+2]!]};
  }
  const counters:Counter[]=[], old=ast.body.statements, out:Statement[]=[];
  function freshList(start:number):{count:number;statements:Statement[]}|undefined {
    const [first,update,result,after,candidate,next,tail]=old.slice(start,start+7);
    if(update?.kind!=='compound-assign'||update.op!=='+'||!numeric(update.value))return;
    const snapshots=[first,result,after];
    if(snapshots.some(s=>s?.kind!=='local'||s.names.length!==1||s.values.length!==1||s.debugDeclaration))return;
    const local=snapshots as Local[];
    const cells=local.map(s=>defs.get(s)?.[0]);
    if(cells.some(b=>!b||b.writes.length||b.reads.length!==1||b.captured))return;
    const staged=candidate?.kind==='local'&&candidate.values[0]?.kind!=='table'?candidate:undefined;
    const declaration=staged?next:candidate, consumer=staged?tail:undefined;
    if(declaration?.kind!=='local'||declaration.names.length!==1||declaration.values.length!==1)return;
    const list=declaration.values[0],site=list?.kind==='table'?list.nativeTableSite:undefined;
    if(list?.kind!=='table'||!site||site.ownerProtoId!==root!.id||list.fields.length!==3||
       list.fields.some((f,j)=>f.key||f.name!==undefined||owners.get(f.value)!==cells[j]))return;
    const at=idx.get(site.pc)??-1,alloc=root!.instructions[at],put=root!.instructions[at+5];
    if(alloc?.opcode!==Op.NEWTABLE||alloc.a!==site.register||put?.opcode!==Op.SETLIST||
       put.a!==alloc.a||put.c!==4||put.aux!==1)return;
    const before=root!.instructions[at+1],add=root!.instructions[at+2],
      answer=root!.instructions[at+3],end=root!.instructions[at+4],line=lineAt(root!,alloc.pc);
    if(!before||!add||!answer||!end||line===undefined||lineAt(root!,put.pc)!==line||
       [before,add,answer,end,put].some(ins=>noOutsideJump.has(ins.pc)))return;
    const matches=counters.filter(t=>{
      if(--budget<0)return false;
      return t.created<alloc.pc&&owners.get(update.target)===t.state&&local.every(s=>owners.get(s.values[0]!)===t.state)&&
       update.value.kind==='literal'&&Object.is(update.value.value,t.delta)&&
       before.opcode===Op.MOVE&&before.a===put.b&&before.b===t.reg&&lineAt(root!,before.pc)===line&&
       add.opcode===Op.ADDK&&add.a===t.reg&&add.b===t.reg&&lineAt(root!,add.pc)===t.updateLine&&
       answer.opcode===Op.MOVE&&answer.a===put.b+1&&answer.b===t.reg&&lineAt(root!,answer.pc)===t.returnLine&&
       end.opcode===Op.MOVE&&end.a===put.b+2&&end.b===t.reg&&lineAt(root!,end.pc)===line;
    });
    if(matches.length!==1)return;
    const t=matches[0]!,k=root!.constants[add.constantIndex??add.c];
    if(k?.kind!=='number'||!Object.is(k.value,t.delta))return;
    const value:Expression={...list,fields:[
      {value:ident(t.state.name)},
      {value:{kind:'call',callee:ident(t.fn),args:[],open:false}},
      {value:ident(t.state.name)},
    ]};
    const ready:Local={...declaration,values:[value]};
    if(!staged)return {count:5,statements:[ready]};
    // The bytecode allocates the table before the reads and write. The next
    // import originally followed SETLIST, so keep that order on recovery.
    if(consumer?.kind!=='expression-stmt'||consumer.expression.kind!=='call'||
       owners.get(consumer.expression.callee)!==defs.get(staged)?.[0]||consumer.expression.nativeSourceLine===undefined||
       staged.values[0]?.kind!=='identifier'||staged.values[0].name===declaration.names[0])return;
    const importIns=root!.instructions[at+6];
    const callee=lookup(importIns,staged,importIns?.a??-1,consumer.expression.nativeSourceLine);
    if(!callee)return;
    return {count:7,statements:[ready,{...consumer,expression:{...consumer.expression,callee,evaluation:undefined}}]};
  }
  function freshMethod(start:number):{count:7;statements:Statement[]}|undefined {
    const [global,before,update,result,after,receiver,install,consumer]=old.slice(start,start+8);
    if(global?.kind!=='local'||before?.kind!=='local'||update?.kind!=='compound-assign'||
       update.op!=='+'||!numeric(update.value)||result?.kind!=='local'||after?.kind!=='local'||
       receiver?.kind!=='local'||receiver.names.length!==1||receiver.values.length!==1||
       install?.kind!=='function-decl'||install.local||consumer?.kind!=='expression-stmt'||
       consumer.expression.kind!=='call')return;
    const snapshots=[before,result,after],cells=snapshots.map(s=>defs.get(s)?.[0]);
    if(snapshots.some(s=>s.names.length!==1||s.values.length!==1||s.debugDeclaration)||
       cells.some(b=>!b||b.reads.length!==1||b.writes.length||b.captured))return;
    const outer=consumer.expression,inner=outer.args[0],line=outer.nativeSourceLine;
    if(!outer.open||outer.args.length!==1||outer.evaluation?.ownerProtoId!==root!.id||line===undefined||
       owners.get(outer.callee)!==defs.get(global)?.[0]||inner?.kind!=='method-call'||
       inner.args.length!==3||inner.args.some((a,j)=>owners.get(a)!==cells[j]))return;
    const owner=defs.get(receiver)?.[0],v=receiver.values[0];
    const site=v?.kind==='table'?v.nativeTableSite:undefined;
    const identity=install.closureIdentity;
    if(!owner||owner.scope!==ast.body||owner.writes.length||owner.captured||owner.reads.length!==2||
       inner.object.kind!=='identifier'||owners.get(inner.object)!==owner||
       !owner.reads.some(r=>r.declarationRoot&&r.statement===install)||
       install.name!==owner.name+'.'+inner.name||v?.kind!=='table'||v.fields.length||!site||
       identity?.ownerProtoId!==root!.id||identity.captureCount||site.ownerProtoId!==root!.id||
       module.prototypes[identity.childProtoId]?.numUpvalues!==0)return;
    const j=idx.get(outer.evaluation.pc)??-1,a=j>=0?root!.instructions[j]:undefined;
    if(a?.opcode!==Op.CALL||a.b!==0||a.c!==1)return;
    const methodIndex=j-2,namecall=root!.instructions[methodIndex],key=root!.constants[namecall?.aux??-1];
    const allocIndex=idx.get(site.pc)??-1,createIndex=idx.get(identity.pc)??-1;
    const alloc=root!.instructions[allocIndex],create=root!.instructions[createIndex],store=root!.instructions[createIndex+1];
    const closure=create&&root!.constants[create.d],field=root!.constants[store?.aux??-1];
    if(!namecall||namecall.opcode!==Op.NAMECALL||namecall.a!==a.a+1||namecall.b!==site.register||
       key?.kind!=='string'||key.value!==inner.name||lineAt(root!,namecall.pc)!==line||noOutsideJump.has(namecall.pc)||
       noOutsideJump.has(a.pc)||alloc?.opcode!==Op.NEWTABLE||alloc.a!==site.register||
       createIndex!==allocIndex+1||create?.opcode!==Op.DUPCLOSURE||closure?.kind!=='closure'||
       closure.protoId!==identity.childProtoId||store?.opcode!==Op.SETTABLEKS||store.a!==create.a||
       store.b!==site.register||field?.kind!=='string'||field.value!==inner.name||createIndex+2>=methodIndex-4)return;
    // The only receiver use until NAMECALL is its exact private field initialization.
    // Moving this closed allocation back ahead of the argument packet cannot
    // change a caller-observed lookup or capture an intervening value.
    for(const i of root!.instructions.slice(createIndex+2,methodIndex)){
      if(--budget<0||i.uses.includes(site.register)||i.defs.includes(site.register))return;
    }
    const matches:Call[]=[];
    for(const t of counters){
      if(--budget<0)return;
      if(owner.name===t.state.name||owners.get(update.target)!==t.state||
         !snapshots.every(s=>owners.get(s.values[0]!)===t.state)||!Object.is(update.value.value,t.delta))continue;
      // Method arguments are staged locals in the reconstructed AST, unlike
      // the direct packet's two after-write raw register references.
      const normalized={...inner,args:[inner.args[0]!,result.values[0]!,after.values[0]!]};
      const p=packet(normalized,cells[0]!,t,0,line);
      if(!p||p.native!==root!.instructions[j-1]||p.native.c!==0||p.native.a!==a.a+1)continue;
      const callee=lookup(root!.instructions[p.start-1],global,a.a,line);
      if(!callee||callee.kind!=='identifier'||callee.name===owner.name)continue;
      matches.push({...outer,callee,args:[{...inner,args:p.args,evaluation:undefined}],evaluation:undefined});
    }
    if(matches.length===1)return {count:7,statements:[receiver,install,{...consumer,expression:matches[0]!}]};
  }
  /** Native arithmetic reads operands at the arithmetic instruction. A raw
   * cell operand can therefore be read after the sibling expression runs,
   * even if it is syntactically first. A prior MOVE is a different value. */
  function numericConsumer(start:number):Statement|undefined {
    const [global,update,consumer]=old.slice(start,start+3);
    if(global?.kind!=='local'||update?.kind!=='compound-assign'||update.op!=='+'||!numeric(update.value)||
       consumer?.kind!=='expression-stmt'||consumer.expression.kind!=='call')return;
    const call=consumer.expression,[binary,tail]=call.args,line=call.nativeSourceLine;
    if(call.args.length!==2||call.open||binary?.kind!=='binary'||binary.nativeReadOrder||!tail||
       owners.get(call.callee)!==defs.get(global)?.[0]||
       call.evaluation?.ownerProtoId!==root!.id||line===undefined)return;
    const op=numericOps.get(binary.op);
    if(op===undefined)return;
    const j=idx.get(call.evaluation.pc)??-1;
    if(j<5)return;
    const [load,add,answer,compute,last,done]=root!.instructions.slice(j-5,j+1);
    if(!load||!add||!answer||!compute||!last||!done||
       done.opcode!==Op.CALL||done.b!==3||done.c!==1||lineAt(root!,done.pc)!==line||
       compute.opcode!==op||compute.a!==done.a+1||
       last.opcode!==Op.MOVE||last.a!==done.a+2||lineAt(root!,last.pc)!==line||
       answer.opcode!==Op.MOVE||answer.a!==last.a||
       [load,add,answer,compute,last,done].some(i=>noOutsideJump.has(i.pc)))return;
    const callee=lookup(load,global,done.a,line);
    if(!callee)return;
    const choices:Expression[]=[];
    for(const t of counters){
      if(--budget<0)return;
      if(t.created>=load.pc||t.reg>=done.a||owners.get(update.target)!==t.state||
        [binary.left,binary.right,tail].some(e=>owners.get(e)!==t.state)||
        update.value.kind!=='literal'||!Object.is(update.value.value,t.delta)||
        add.opcode!==Op.ADDK||add.a!==t.reg||add.b!==t.reg||lineAt(root!,add.pc)!==t.updateLine||
        answer.b!==t.reg||lineAt(root!,answer.pc)!==t.returnLine||lineAt(root!,compute.pc)!==t.returnLine||last.b!==t.reg||
        line===t.returnLine||line===t.updateLine)continue;
      const k=root!.constants[add.constantIndex??add.c];
      if(k?.kind!=='number'||!Object.is(k.value,t.delta))continue;
      const first=compute.b===answer.a&&compute.c===t.reg;
      const second=compute.b===t.reg&&compute.c===answer.a;
      if(!first&&!second)continue;
      const recovered:Expression={kind:'call',callee:ident(t.fn),args:[],open:false};
      choices.push({...binary,left:first?recovered:binary.left,right:second?recovered:binary.right});
    }
    return choices.length===1?{...consumer,expression:{...call,callee,args:[choices[0]!,tail],evaluation:undefined}}:undefined;
  }
  let changed=false;
  for(let i=0;i<old.length;i++){
    if(--budget<0)return ast;
    const s=old[i]!;
    if(s.kind==='function-decl'){
      const t=findCounter(s);
      if(t)counters.push(t);
    }
    if(s.kind!=='local'||!counters.length){out.push(s);continue;}
    const method=freshMethod(i);
    if(method){out.push(...method.statements);i+=method.count;changed=true;continue;}
    const arithmetic=numericConsumer(i);
    if(arithmetic){out.push(arithmetic);i+=2;changed=true;continue;}
    const list=freshList(i);
    if(list){out.push(...list.statements);i+=list.count-1;changed=true;continue;}
    // One staged callee, or an open nested consumer with a second staged
    // callee. The snapshots have no readers outside the exact packet.
    const two=old[i+1]?.kind==='local'&&old[i+2]?.kind==='local';
    const inside=two?old[i+1] as Local:undefined;
    const snap=old[i+(two?2:1)],w=old[i+(two?3:2)],call=old[i+(two?4:3)];
    if(snap?.kind!=='local'||snap.names.length!==1||snap.values.length!==1||snap.debugDeclaration||
       w?.kind!=='compound-assign'||w.op!=='+'||!numeric(w.value)||
       call?.kind!=='expression-stmt'||call.expression.kind!=='call'||!(call.expression.callee.kind==='identifier'&&
         owners.get(call.expression.callee)===defs.get(s)?.[0])){out.push(s);continue;}
    const before=defs.get(snap)?.[0], outer=call.expression, inner=inside&&outer.args.length===1&&outer.args[0]?.kind==='call'?outer.args[0]:undefined;
    if(!before||before.writes.length||before.captured||before.reads.length!==1||
       two&&(!inner||inner.callee.kind!=='identifier'||owners.get(inner.callee)!==defs.get(inside!)?.[0]||!outer.open)||
       outer.nativeSourceLine===undefined){out.push(s);continue;}
    const choices:Call[]=[];
    for(const t of counters){
      if(--budget<0)return ast;
      if(owners.get(w.target)!==t.state||owners.get(snap.values[0]!)!==t.state||!Object.is(w.value.value,t.delta))continue;
      const c=inner||outer,p=packet(c,before,t,inner?1:0);
      if(!p||c.nativeSourceLine!==outer.nativeSourceLine)continue;
      if(inner){
        const anchor=idx.get(outer.evaluation?.pc??-1)??-1, native=root.instructions[anchor], start=root.instructions[p.start-1];
        const off=inner.args[0];
        if(outer.evaluation?.ownerProtoId!==root.id||native?.opcode!==Op.CALL||native.a!==p.native.a-1||
           native.b!==0||native.c!==1||p.native.c!==0||native!==root.instructions[p.start+5]||
           start?.opcode!==Op.LOADN||start.a!==p.native.a+1||!numeric(off)||!Object.is(start.d,off.value)||
           noOutsideJump.has(native.pc))continue;
        const a=lookup(root.instructions[p.start-3],s,native.a,outer.nativeSourceLine),
          b=lookup(root.instructions[p.start-2],inside!,p.native.a,outer.nativeSourceLine);
        if(!a||!b)continue;
        choices.push({...outer,callee:a,args:[{...inner,callee:b,args:p.args,evaluation:undefined}],evaluation:undefined});
      }else{
        const a=lookup(root.instructions[p.start-1],s,p.native.a,outer.nativeSourceLine);
        if(a&&p.native.c===1)choices.push({...outer,callee:a,args:p.args,evaluation:undefined});
      }
    }
    if(choices.length===1){out.push({...call,expression:choices[0]!});i+=two?4:3;changed=true;}
    else out.push(s);
  }
  return changed?{...ast,body:{...ast.body,statements:out}}:ast;
}
