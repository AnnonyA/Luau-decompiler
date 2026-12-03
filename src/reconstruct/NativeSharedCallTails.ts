import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression,type LocalDeclaration,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Call=Extract<Expression,{kind:"call"|"method-call"}>;
const isCall=(x:Expression|undefined):x is Call=>x?.kind==="call"||x?.kind==="method-call";
const firstCall=(stmt:Statement|undefined): Call|undefined=>
  stmt?.kind==="local" && stmt.names.length===1 && stmt.values.length===1 && isCall(stmt.values[0]) ? stmt.values[0] : undefined;

/** A CFG join can become two terminal source regions that each instantiate
 * an identical closure. Duplicating one native call site changes observations
 * such as the caller's debug line. Restore the join only when every effect
 * and closure has the exact same original native origin, and the AST copies
 * match with one-to-one lexical bindings. */
export function recoverNativeSharedCallTails(ast:Chunk, normalized:BytecodeModule, raw:BytecodeModule):Chunk{
  const eligible=new Set(raw.prototypes.filter(p=>
    p.instructions.filter(i=>i.call).length>=3&&p.instructions.some(i=>i.jumpTarget!==undefined)).map(p=>p.id));
  if(!eligible.size)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const declarations=new Map<object,LexicalBinding[]>();
  const references=new Map<object,LexicalBinding|null>();
  for(const b of bindings){
    const list=declarations.get(b.declaration)??[];
    list.push(b);declarations.set(b.declaration,list);
    for(const {node} of [...b.reads,...b.writes]){
      const prev=references.get(node);
      references.set(node,prev===undefined||prev===b?b:null);
    }
  }
  const rawStep=(id:number,pc:number)=>{
    const normalizedStep=normalized.prototypes[id]?.instructions.find(i=>i.pc===pc);
    const origin=normalizedStep?.originalPc??normalizedStep?.pc;
    return raw.prototypes[id]?.instructions.find(i=>i.pc===origin);
  };
  function equalTail(a:readonly Statement[],b:readonly Statement[],id:number,wantClosure=true,minCalls=3,oneIterator=false):boolean{
    const aliases=new Map<LexicalBinding,LexicalBinding>(),inverse=new Set<LexicalBinding>();
    let fuel=1500;
    const editions={calls:0,closures:0};
    function same(x:unknown,y:unknown):boolean{
      if(--fuel<0)return false;
      if(Array.isArray(x)||Array.isArray(y))return Array.isArray(x)&&Array.isArray(y)&&x.length===y.length&&x.every((q,i)=>same(q,y[i]));
      if(x===null||y===null||typeof x!=="object"||typeof y!=="object")return Object.is(x,y);
      const l=x as Record<string,unknown>,r=y as Record<string,unknown>;
      if(l.kind!==r.kind||l.syntheticLoopTail||r.syntheticLoopTail||
        (["function-decl","for","numeric-for","while","repeat"].includes(String(l.kind))||l.kind==="generic-for"&&!oneIterator))return false;
      if(l.kind==="identifier"){
        const aa=references.get(l),bb=references.get(r);
        if(aa===null||bb===null)return false;
        return aa?!!bb&&(aliases.get(aa)??aa)===bb:!bb&&l.name===r.name;
      }
      if(l.kind==="call"||l.kind==="method-call"){
        const a=(x as Call).evaluation,b=(y as Call).evaluation;
        if(a?.ownerProtoId!==id||b?.ownerProtoId!==id||a.pc!==b.pc||!rawStep(id,a.pc)?.call)return false;
        editions.calls++;
      }
      if(l.kind==="function-expr"){
        const a=x as Extract<Expression,{kind:"function-expr"}>,b=y as typeof a;
        if(a.params.length||b.params.length||a.isVararg||b.isVararg||
          a.body.statements.length!==1||b.body.statements.length!==1||
          a.body.statements[0]?.kind!=="return"||b.body.statements[0]?.kind!=="return"||
          a.creationSite?.ownerProtoId!==id||b.creationSite?.ownerProtoId!==id||a.creationSite.pc!==b.creationSite.pc)return false;
        const inst=rawStep(id,a.creationSite.pc);
        if(inst?.opcode!==Opcode.NEWCLOSURE&&inst?.opcode!==Opcode.DUPCLOSURE)return false;
        editions.closures++;
      }
      const keys=new Set([...Object.keys(l),...Object.keys(r)]);
      if(l.kind==="local"||l.kind==="generic-for"){
        const aa=declarations.get(l),bb=declarations.get(r);
        if(!aa||!bb||aa.length!==bb.length)return false;
        for(const [i,c] of aa.entries()){
          const d=bb[i]!;
          if(aliases.has(c)||inverse.has(d))return false;
          aliases.set(c,d);inverse.add(d);
        }
        keys.delete("names");
      }
      return [...keys].every(k=>same(l[k],r[k]));
    }
    return same(a,b)&&editions.calls>=minCalls&&editions.closures===(wantClosure?1:0);
  }
  function callOwner(nodes:readonly Statement[]):number|undefined {
    const pending:unknown[]=[nodes];
    for(let fuel=400;pending.length&&fuel>0;fuel--){
      const node=pending.pop();
      if(!node||typeof node!=="object")continue;
      const value=node as Expression;
      if(isCall(value)&&value.evaluation)return value.evaluation.ownerProtoId;
      for(const child of Object.values(node))if(child&&typeof child==="object")pending.push(child);
    }
  }
  /** A JUMPIFEQ into an effect lane and the following comparison's successful
   * fallthrough can appear as two copies in the structured AST. Rejoin that
   * lane without touching the comparisons or its alternative body. */
  const either=(b:typeof ast.body):typeof ast.body=>{
    for(const [index,outer] of b.statements.entries()){
      if(outer.kind!=="if"||outer.alternate||outer.branches.length||outer.test.kind!=="binary"||
        outer.test.op!=="~="||outer.consequent.statements.length<3)continue;
      const [inner,...other]=outer.consequent.statements;
      if(inner?.kind!=="if"||inner.alternate||inner.branches.length||inner.test.kind!=="binary"||
        inner.test.op!=="=="||other.at(-1)?.kind!=="return")continue;
      const shared=b.statements.slice(index+1), replay=inner.consequent.statements;
      if(shared.length<4||shared.length>12||shared.length!==replay.length||
        shared.at(-1)?.kind!=="return"||replay.at(-1)?.kind!=="return")continue;
      const id=callOwner(shared);
      if(id===undefined||!eligible.has(id)||!equalTail(replay,shared,id,false))continue;
      return {...b,statements:[...b.statements.slice(0,index),{...outer,
        test:{kind:"binary",op:"or",left:{...outer.test,op:"=="},right:inner.test},
        consequent:block(shared),alternate:block(other)}]};
    }
    return b;
  };
  const body=rewriteBlocks(ast.body,(b,isFunctionBody)=>{
    if(!isFunctionBody||b===ast.body||b.statements.length<7||b.statements.length>25)return b;
    for(const [i,s] of b.statements.entries()){
      if(s.kind!=="if"||s.branches.length||s.alternate||s.consequent.statements.length<6)continue;
      const outside=b.statements.slice(i+1);
      if(outside[0]?.kind!=="assign"||outside[1]?.kind!=="assign")continue;
      const shared=outside.slice(2), first=firstCall(shared[0]), ev=first?.evaluation;
      if(!ev||!eligible.has(ev.ownerProtoId)||shared.length<5||shared.at(-1)?.kind!=="return")continue;
      const inst=rawStep(ev.ownerProtoId,ev.pc);
      const points=ev.operandPcs.flatMap(pc=>{
        const op=pc===undefined || pc<0 ? undefined : rawStep(ev.ownerProtoId,pc);
        return op?[op.pc]:[];
      });
      if(!inst?.call||!points.length)continue;
      const instructions=raw.prototypes[ev.ownerProtoId]?.instructions;
      if(!instructions)continue;
      let start=Math.min(inst.pc,...points);
      const idx=instructions.findIndex(step=>step.pc===start), head=instructions[idx], qualifier=instructions[idx-1];
      // O0 stores the qualifier lookup immediately before its property lookup.
      if(head?.opcode===Opcode.GETTABLEKS&&qualifier&&
        (qualifier.opcode===Opcode.GETGLOBAL||qualifier.opcode===Opcode.GETUPVAL)&&qualifier.a===head.b)start=qualifier.pc;
      if(!instructions.some(x=>x.pc<start && x.jumpTarget===start))continue;
      const prefix=s.consequent.statements.slice(0,-shared.length), a=s.consequent.statements.slice(-shared.length);
      if(prefix.length<1||prefix.length>5)continue;
      const aFirst=firstCall(a[0])?.evaluation;
      if(aFirst?.ownerProtoId!==ev.ownerProtoId||aFirst.pc!==ev.pc||!equalTail(a,shared,ev.ownerProtoId))continue;
      // Verify the first shared call has its original lexical destination.
      // Already-expanded aliases may supply the same printed name without
      // denoting the same register initialization.
      const x=(a[0] as LocalDeclaration).definition,y=(shared[0] as LocalDeclaration).definition;
      if(!x||!y||x.prototypeId!==ev.ownerProtoId||y.prototypeId!==ev.ownerProtoId||x.register!==y.register||x.pc!==y.pc)continue;
      return {...b,statements:[...b.statements.slice(0,i),
        {...s,consequent:block(prefix),alternate:block(outside.slice(0,2))},...shared]};
    }
    return b;
  });
  const joined=rewriteBlocks(body,either);
  const inverse=(e:Expression, fuel=18):Expression=>{
    if(fuel<=0)return {kind:"unary",op:"not",argument:e};
    if(e.kind==="paren")return inverse(e.expression,fuel-1);
    if(e.kind==="unary"&&e.op==="not")return e.argument;
    if(e.kind==="binary"&&(e.op==="=="||e.op==="~="))return {...e,op:e.op==="=="?"~=":"=="};
    if(e.kind==="binary"&&(e.op==="and"||e.op==="or"))return {...e,op:e.op==="and"?"or":"and",
      left:inverse(e.left,fuel-1),right:inverse(e.right,fuel-1)};
    return {kind:"unary",op:"not",argument:e};
  };
  const converged=rewriteBlocks(joined,b=>{
    let changed=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||!outer.alternate||outer.consequent.statements.length!==1)return outer;
      const [inner]=outer.consequent.statements;
      if(inner?.kind!=="if"||inner.branches.length||inner.alternate)return outer;
      const a=inner.consequent.statements,z=outer.alternate.statements;
      if(a.length!==z.length||a.length<4||a.length>20)return outer;
      const id=callOwner(z);
      if(id===undefined||!eligible.has(id)||!equalTail(a,z,id,false))return outer;
      // In condition position, !first or second checks second only on the
      // original successful first arm. Keep every original __eq and lookup.
      changed=true;
      return {...outer,test:{kind:"binary" as const,op:"or" as const,left:inverse(outer.test),right:inner.test},
        consequent:outer.alternate,alternate:undefined};
    });
    return changed?{...b,statements}:b;
  });
  // Three OR alternatives can converge on a native write/write/method
  // packet. The middle comparison's left source operand may be a local
  // snapshot, emitted before a reversed <=. Reversing that spelling back
  // to >= preserves both operand lookup order and __le argument order.
  const ordered=rewriteBlocks(converged,b=>{
    let dirty=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||!outer.alternate||outer.consequent.statements.length!==2||
        outer.test.kind!=="binary"||outer.test.op!=="~=")return outer;
      const [snapshot,middle]=outer.consequent.statements;
      if(snapshot?.kind!=="local"||snapshot.names.length!==1||snapshot.values.length!==1||
        snapshot.definition?.debugName||snapshot.debugDeclaration||snapshot.types?.some(Boolean)||
        middle?.kind!=="if"||middle.branches.length||!middle.alternate||
        middle.consequent.statements.length!==1||middle.test.kind!=="unary"||middle.test.op!=="not")return outer;
      const [last]=middle.consequent.statements;
      if(last?.kind!=="if"||last.branches.length||last.alternate)return outer;
      let comp=middle.test.argument;
      for(let limit=0;limit<8&&comp.kind==="paren";limit++)comp=comp.expression;
      if(comp.kind!=="binary"||comp.op!=="<="||comp.left.kind!=="property"||comp.right.kind!=="identifier")return outer;
      const operand=snapshot.values[0],slot=references.get(comp.right);
      if(operand?.kind!=="property"||!slot||slot.declaration!==snapshot||slot.captured||slot.writes.length||
        slot.reads.length!==1||slot.reads[0]?.node!==comp.right)return outer;
      const a=outer.alternate.statements,m=middle.alternate.statements,z=last.consequent.statements;
      if(a.length!==3||m.length!==3||z.length!==3)return outer;
      const [one,two,call]=a;
      if(one?.kind!=="assign"||two?.kind!=="assign"||call?.kind!=="expression-stmt"||call.expression.kind!=="method-call"||
        one.targets.length!==1||two.targets.length!==1||one.values.length!==1||two.values.length!==1||
        one.targets[0]?.kind!=="property"||two.targets[0]?.kind!=="property"||
        one.values[0]?.kind!=="property"||two.values[0]?.kind!=="property")return outer;
      const ev=call.expression.evaluation;
      if(!ev||!equalTail(a,m,ev.ownerProtoId,false,1)||!equalTail(a,z,ev.ownerProtoId,false,1))return outer;
      const native=rawStep(ev.ownerProtoId,ev.pc), p=raw.prototypes[ev.ownerProtoId];
      const at=p?.instructions.findIndex(i=>i===native)??-1;
      if(!p||at<5||native?.call?.resultCount!==0)return outer;
      const [readOne,storeOne,readTwo,storeTwo,method]=p.instructions.slice(at-5,at);
      const expected=[one.values[0].name,one.targets[0].name,two.values[0].name,two.targets[0].name];
      const ops=[readOne,storeOne,readTwo,storeTwo];
      if(!ops.every((i,n)=>{
        const k=i?.constantIndex===undefined?undefined:p.constants[i.constantIndex];
        return i?.opcode===(n%2===0?Opcode.GETTABLEKS:Opcode.SETTABLEKS)&&k?.kind==="string"&&k.value===expected[n];
      })||method?.opcode!==Opcode.NAMECALL||readOne?.a!==storeOne?.a||readTwo?.a!==storeTwo?.a||
        readOne?.b!==storeOne?.b||readTwo?.b!==storeTwo?.b||readOne?.b!==readTwo?.b||
        p.instructions.filter(i=>i.jumpTarget===readOne?.pc&&i.pc<readOne!.pc).length<2)return outer;
      dirty=true;
      const swapped:Expression={...comp,op:">=",left:operand,right:comp.left};
      return {...outer,test:{kind:"binary" as const,op:"or" as const,
        left:{kind:"binary" as const,op:"or" as const,left:{...outer.test,op:"==" as const},right:swapped},
        right:last.test},consequent:outer.alternate,alternate:undefined};
    });
    return dirty?{...b,statements}:b;
  });
  // A ladder arm and its fallthrough can expand one native effect lane
  // into three copies plus an entirely different default. Rejoin the three
  // faithful copies; neither successful earlier arms nor defaults rerun.
  const terminalCases=rewriteBlocks(ordered,b=>{
    for(const [at,statement] of b.statements.entries()){
      if(statement.kind!=="if"||statement.branches.length!==1)continue;
      const gate=statement.branches[0]!;
      if(gate.test.kind!=="binary"||gate.test.op!=="~=")continue;
      const terminal=statement.alternate===undefined;
      if(terminal&&statement.consequent.statements.at(-1)?.kind!=="return")continue;
      const shared=statement.alternate?.statements??b.statements.slice(at+1);
      if(shared.length!==(terminal?3:2)||(terminal&&shared.at(-1)?.kind!=="return"))continue;
      const [inner,...rest]=gate.body.statements;
      if(inner?.kind!=="if"||inner.test.kind!=="binary"||inner.test.op!=="~="||inner.branches.length||
        (terminal?!!inner.alternate:(!inner.alternate||rest.length!==0)))continue;
      const middle=inner.alternate?.statements??rest;
      const [leaf,...defaultTail]=inner.consequent.statements;
      if(leaf?.kind!=="if"||leaf.test.kind!=="binary"||leaf.test.op!=="=="||!leaf.branches.length||
        (terminal?(!!leaf.alternate||defaultTail.at(-1)?.kind!=="return"):(!leaf.alternate||defaultTail.length!==0)))continue;
      const id=callOwner(shared);
      if(id===undefined||!eligible.has(id)||
        !equalTail(shared,middle,id,false,2)||!equalTail(shared,leaf.consequent.statements,id,false,2))continue;
      const [first,...more]=leaf.branches;
      if(!first||(terminal&&leaf.branches.some(a=>a.body.statements.at(-1)?.kind!=="return")))continue;
      const restored:Statement={...statement,branches:[{test:{kind:"binary",op:"or",
        left:{kind:"binary",op:"or",left:{...gate.test,op:"=="},right:{...inner.test,op:"=="}},
        right:leaf.test},body:block(shared)}],alternate:block([
          {...leaf,test:first.test,consequent:first.body,branches:more},...defaultTail,
        ])};
      return {...b,statements:[...b.statements.slice(0,at),restored,...(terminal?[]:b.statements.slice(at+1))]};
    }
    return b;
  });
  // One terminal call is sometimes copied into the complement of each
  // term of a short-circuit AND. Native CALL/RETURN identity distinguishes
  // these copies from two separately written terminal source calls.
  const eitherReturn=rewriteBlocks(terminalCases,b=>{
    const fallback=b.statements.at(-1), outer=b.statements.at(-2);
    if(fallback?.kind!=="return"||fallback.values.length!==1||outer?.kind!=="if"||
      outer.alternate||outer.branches.length||outer.consequent.statements.length!==2||
      outer.test.kind!=="binary"||outer.test.op!=="~=")return b;
    const [inner,duplicate]=outer.consequent.statements;
    if(inner?.kind!=="if"||inner.alternate||inner.branches.length||
      inner.test.kind!=="binary"||inner.test.op!=="~="||inner.consequent.statements.length!==1||
      inner.consequent.statements[0]?.kind!=="return"||duplicate?.kind!=="return")return b;
    const x=fallback.values[0], normalCall=x?.kind==="paren"?x.expression:x;
    if(!isCall(normalCall)||!normalCall.evaluation)return b;
    const ev=normalCall.evaluation, origin=rawStep(ev.ownerProtoId,ev.pc);
    const p=raw.prototypes[ev.ownerProtoId];
    const index=p?.instructions.findIndex(i=>i===origin)??-1, next=p?.instructions[index+1];
    if(index<0||!origin?.call||next?.opcode!==Opcode.RETURN||next.a!==origin.a||
      !((x?.kind==="paren"&&origin.call.resultCount===1&&next.b===2)||
        (x?.kind!=="paren"&&origin.call.resultCount==="multret"&&next.b===0))||
      !equalTail([fallback],[duplicate],ev.ownerProtoId,false,1))return b;
    return {...b,statements:[...b.statements.slice(0,-2),{...outer,
      test:{kind:"binary",op:"or",left:{...outer.test,op:"=="},right:{...inner.test,op:"=="}},
      consequent:block([fallback])},inner.consequent.statements[0]]};
  });
  // Distinct guard routes can share an indexed store or a no-result
  // call followed by local scalar resets. Recover the native lane only
  // when both emitted copies use the same CALL and destinations.
  const restoredEffects=rewriteBlocks(eitherReturn,b=>{
    let changed=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||outer.consequent.statements.length!==1||
        !outer.alternate||outer.alternate.statements.length>3)return outer;
      const [inner]=outer.consequent.statements, shared=outer.alternate.statements;
      if(inner?.kind!=="if"||inner.branches.length||inner.alternate||
        inner.consequent.statements.length!==shared.length)return outer;
      const indexed=shared.length===1&&shared[0]?.kind==="assign"&&shared[0].targets.length===1&&
        shared[0].targets[0]?.kind==="index"&&shared[0].values.length===1&&shared[0].values[0]?.kind==="method-call"
        ? shared[0].values[0] : undefined;
      const resetCall=shared.length===3&&shared[0]?.kind==="expression-stmt"&&isCall(shared[0].expression)
        ? shared[0].expression : undefined;
      const ev=(indexed??resetCall)?.evaluation;
      if(!ev)return outer;
      const call=rawStep(ev.ownerProtoId,ev.pc), p=raw.prototypes[ev.ownerProtoId];
      const at=p?.instructions.findIndex(i=>i===call)??-1;
      const store=p?.instructions[at+1], second=p?.instructions[at+2];
      if(at<1||!call?.call)return outer;
      if(indexed){
        if(call.call.resultCount!==1||store?.opcode!==Opcode.SETTABLE||store.a!==call.a)return outer;
      }else{
        const zero=(i:typeof store):i is NonNullable<typeof store>=>{
          if(i?.opcode===Opcode.LOADN)return i.d===0;
          const c=i?.constantIndex===undefined?undefined:p?.constants[i.constantIndex];
          return i?.opcode===Opcode.LOADK&&c?.kind==="number"&&Object.is(c.value,0);
        };
        if(call.call.resultCount!==0||!zero(store)||!zero(second)||store.a===second.a)return outer;
        const slots=shared.slice(1).map(s=>{
          if(s.kind!=="assign"||s.targets.length!==1||s.targets[0]?.kind!=="identifier"||
             s.values.length!==1||s.values[0]?.kind!=="literal"||!Object.is(s.values[0].value,0))return undefined;
          return references.get(s.targets[0]);
        });
        if(!slots[0]||!slots[1]||slots[0]===slots[1])return outer;
      }
      if(!equalTail(shared,inner.consequent.statements,ev.ownerProtoId,false,1))return outer;
      changed=true;
      return {...outer,test:{kind:"binary" as const,op:"or" as const,left:inverse(outer.test),right:inner.test},
        consequent:outer.alternate,alternate:undefined};
    });
    return changed?{...b,statements}:b;
  });
  // A shared open-argument terminal call can follow either a direct
  // cleanup call or the inlined generic iterator in optimized bytecode.
  // Keep the iterator packet, the state write, and the entire argument pack.
  const sharedVarargs=rewriteBlocks(restoredEffects,b=>{
    let changed=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||outer.consequent.statements.length!==1||
        outer.test.kind!=="binary"||outer.test.op!=="~="||outer.alternate?.statements.length!==3)return outer;
      const [inner]=outer.consequent.statements;
      if(inner?.kind!=="if"||inner.branches.length||inner.alternate||inner.test.kind!=="binary"||
        inner.test.op!=="<"||inner.consequent.statements.length!==3)return outer;
      const [cleanup,flag,open]=outer.alternate.statements;
      if(flag?.kind!=="assign"||flag.targets.length!==1||flag.targets[0]?.kind!=="identifier"||
        flag.values.length!==1||flag.values[0]?.kind!=="literal"||flag.values[0].value!==true||
        open?.kind!=="expression-stmt"||open.expression.kind!=="call"||
        open.expression.args.length!==1||open.expression.args[0]?.kind!=="vararg")return outer;
      const ev=open.expression.evaluation;
      if(!ev)return outer;
      const owner=ev.ownerProtoId,native=rawStep(owner,ev.pc),p=raw.prototypes[owner];
      const at=p?.instructions.findIndex(i=>i===native)??-1;
      if(at<3||!p||native?.call?.argumentCount!=="multret"||native.call.resultCount!==0||
        p.instructions[at-1]?.opcode!==Opcode.GETVARARGS||p.instructions[at-1]?.a!==native.a+1||
        p.instructions[at-2]?.opcode!==Opcode.GETUPVAL)return outer;
      if(cleanup?.kind==="generic-for"){
        const [iter]=cleanup.iterators, [effect]=cleanup.body.statements;
        if(cleanup.names.length!==2||cleanup.iterators.length!==1||iter?.kind!=="call"||
          cleanup.body.statements.length!==1||effect?.kind!=="expression-stmt"||
          effect.expression.kind!=="method-call"||effect.expression.args.length!==0)return outer;
        const ie=iter.evaluation, ce=effect.expression.evaluation;
        if(ie?.ownerProtoId!==owner||ce?.ownerProtoId!==owner)return outer;
        const i=rawStep(owner,ie.pc), c=rawStep(owner,ce.pc);
        const idx=p.instructions.findIndex(q=>q===i);
        const begin=p.instructions[idx+1];
        const step=p.instructions.find(q=>q.pc===begin?.jumpTarget);
        if(idx<0||i?.call?.resultCount!==3||c?.call?.resultCount!==0||
          (begin?.opcode!==Opcode.FORGPREP&&begin?.opcode!==Opcode.FORGPREP_INEXT&&begin?.opcode!==Opcode.FORGPREP_NEXT)||
          step?.opcode!==Opcode.FORGLOOP||step.a!==i.a||!c||c.pc>=step.pc||c.pc<=begin.pc)return outer;
      }else if(cleanup?.kind!=="expression-stmt"||!isCall(cleanup.expression)||cleanup.expression.args.length)return outer;
      if(!equalTail(outer.alternate.statements,inner.consequent.statements,owner,false,2,true))return outer;
      changed=true;
      return {...outer,test:{kind:"binary" as const,op:"or" as const,left:inverse(outer.test),right:inner.test},
        consequent:outer.alternate,alternate:undefined};
    });
    return changed?{...b,statements}:b;
  });
  // Both sides of the outer guard may share one effectful lane; the
  // inner guard's other arm remains separate. Require the same native
  // three-call packet and lexical stores, not only identical spelling.
  const alternateLane=rewriteBlocks(sharedVarargs,b=>{
    let changed=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||outer.test.kind!=="binary"||outer.test.op!=="=="||
        outer.consequent.statements.length!==1||outer.alternate?.statements.length!==4)return outer;
      const [inner]=outer.consequent.statements;
      const [init,derive,update,reset]=outer.alternate.statements;
      if(inner?.kind!=="if"||inner.branches.length||inner.test.kind!=="binary"||inner.test.op!=="~="||
        inner.alternate?.statements.length!==1||inner.consequent.statements.length!==4||
        init?.kind!=="assign"||init.targets.length!==1||init.targets[0]?.kind!=="identifier"||
        init.values.length!==1||init.values[0]?.kind!=="if-expr"||
        derive?.kind!=="local"||derive.values.length!==1||derive.values[0]?.kind!=="method-call"||
        update?.kind!=="if"||update.branches.length||update.alternate||update.consequent.statements.length!==1||
        reset?.kind!=="assign"||reset.targets.length!==1||reset.targets[0]?.kind!=="identifier"||
        reset.values.length!==1||reset.values[0]?.kind!=="literal"||reset.values[0].value!==null)return outer;
      const other=inner.alternate.statements[0];
      if(other?.kind!=="assign"||other.targets.length!==1||other.targets[0]?.kind!=="identifier"||
        !references.get(other.targets[0])||references.get(other.targets[0])!==references.get(init.targets[0])||
        other.values.length!==1||other.values[0]?.kind!=="identifier")return outer;
      const id=derive.values[0].evaluation?.ownerProtoId;
      if(id===undefined||!equalTail(outer.alternate.statements,inner.consequent.statements,id,false,3))return outer;
      changed=true;
      return {...outer,test:{kind:"binary" as const,op:"or" as const,left:inverse(outer.test),right:inner.test},
        consequent:outer.alternate,alternate:inner.alternate};
    });
    return changed?{...b,statements}:b;
  });
  // A failed first probe and an incompatible second value can both reach
  // the same native diagnostic call, ahead of unrelated success arms.
  const diagnosticLane=rewriteBlocks(alternateLane,b=>{
    let changed=false;
    const statements=b.statements.map(outer=>{
      if(outer.kind!=="if"||outer.branches.length||outer.test.kind!=="identifier"||
        outer.consequent.statements.length!==1||outer.alternate?.statements.length!==1)return outer;
      const [inner]=outer.consequent.statements,[shared]=outer.alternate.statements;
      if(inner?.kind!=="if"||inner.test.kind!=="binary"||inner.test.op!=="~="||inner.branches.length!==1||
        !inner.alternate||inner.consequent.statements.length!==1||
        shared?.kind!=="expression-stmt"||shared.expression.kind!=="call"||shared.expression.open)return outer;
      const site=shared.expression.evaluation;
      if(!site)return outer;
      const call=rawStep(site.ownerProtoId,site.pc)?.call;
      if(!call||call.resultCount!==0||call.argumentCount!==shared.expression.args.length||
        !equalTail([shared],inner.consequent.statements,site.ownerProtoId,false,1))return outer;
      changed=true;
      return {...outer,test:{kind:"binary" as const,op:"or" as const,left:inverse(outer.test),right:inner.test},
        consequent:outer.alternate,branches:inner.branches,alternate:inner.alternate};
    });
    return changed?{...b,statements}:b;
  });
  return diagnosticLane===ast.body?ast:{...ast,body:diagnosticLane};
}
