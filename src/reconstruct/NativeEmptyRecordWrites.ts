import {analyzeBindings,type LexicalBinding} from '../analysis/Bindings.js';
import {ident,type Chunk,type Expression,type LocalDeclaration,type Statement} from '../ast/Ast.js';
import {rewriteBlocks} from '../ast/AstWalk.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';

type Invoke=Extract<Expression,{kind:'call'|'method-call'}>;
function invoke(e:Expression|undefined):Invoke|undefined {
  while(e?.kind==='paren')e=e.expression;
  return e?.kind==='call'||e?.kind==='method-call'?e:undefined;
}
const prep=new Set([Op.MOVE,Op.LOADN,Op.LOADK,Op.LOADKX,Op.LOADB,Op.LOADNIL,
  Op.GETGLOBAL,Op.GETIMPORT,Op.GETUPVAL,Op.GETTABLE,Op.GETTABLEKS,Op.GETTABLEN,Op.NAMECALL]);

/** A native empty table can have its first dynamic write reconstructed as a
 * nonempty constructor after two staged calls. Restore allocation and the
 * original write point only when the native packet proves key-call before
 * value-call, exactly one result each, and no earlier access to the table. */
export function recoverNativeEmptyRecordWrites(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.instructions.some(i=>i.opcode===Op.SETTABLE)))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const byRead=new Map<Expression,LexicalBinding|null>();
  const byDecl=new Map<LocalDeclaration,LexicalBinding>();
  const nameUses=new Map<string,number>();
  for(const b of bindings){
    nameUses.set(b.name,(nameUses.get(b.name)??0)+1);
    if(b.declaration.kind==='local'&&b.declaration.names.length===1)byDecl.set(b.declaration,b);
    for(const r of b.reads){
      const prior=byRead.get(r.node);
      byRead.set(r.node,prior===undefined||prior===b?b:null);
    }
  }
  const maps=new Map<number,{index:Map<number,number>;orig:Map<number,number>;jumps:Set<number>}>();
  let changed=false;
  const body=rewriteBlocks(ast.body,b=>{
    if(b.statements.length>2400)return b;
    const where=new Map(b.statements.map((s,j)=>[s,j]));
    for(const [idx,s] of b.statements.entries()){
      if(s.kind!=='local'||s.names.length!==1||s.values.length!==1)continue;
      const table=s.values[0],site=table?.kind==='table'?table.nativeTableSite:undefined;
      if(!site||table?.kind!=='table'||table.fields.length!==1)continue;
      const f=table.fields[0]!,owner=byDecl.get(s);
      if(!owner||owner.scope!==b||globals.has(owner.name)||nameUses.get(owner.name)!==1||
         f.list||f.name!==undefined||f.key?.kind!=='identifier'||f.value.kind!=='identifier')continue;
      const kb=byRead.get(f.key),vb=byRead.get(f.value),k=kb?.declaration,v=vb?.declaration;
      if(!kb||!vb||kb===vb||kb.scope!==b||vb.scope!==b||kb.captured||vb.captured||
         kb.writes.length||vb.writes.length||kb.reads.length!==1||vb.reads.length!==1||
         kb.reads[0]?.statement!==s||vb.reads[0]?.statement!==s||k?.kind!=='local'||v?.kind!=='local'||
         k.debugDeclaration||v.debugDeclaration||k.definition?.debugName||v.definition?.debugName||k.types?.some(Boolean)||v.types?.some(Boolean)||
         k.names.length!==1||k.values.length!==1||v.names.length!==1||v.values.length!==1)continue;
      const before=where.get(k),second=where.get(v);
      if(before===undefined||second!==before+1||second>=idx)continue;
      const key=invoke(k.values[0]),value=invoke(v.values[0]);
      const p=raw.prototypes[site.ownerProtoId], n=normalized.prototypes[site.ownerProtoId];
      if(!p?.lineInfo||!n||p.instructions.length>18_000||
         key?.evaluation?.ownerProtoId!==p.id||value?.evaluation?.ownerProtoId!==p.id)continue;
      let m=maps.get(p.id);
      if(!m){m={index:new Map(p.instructions.map((i,j)=>[i.pc,j])),
        orig:new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc])),
        jumps:new Set(p.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]))};maps.set(p.id,m);}
      const at=m.index.get(m.orig.get(site.pc)??-1),keyAt=m.index.get(m.orig.get(key.evaluation.pc)??-1);
      const valueAt=m.index.get(m.orig.get(value.evaluation.pc)??-1);
      if(at===undefined||keyAt===undefined||valueAt===undefined||keyAt<=at||valueAt<=keyAt||valueAt-at>44)continue;
      const [make,kCall,vCall,set]=[p.instructions[at]!,p.instructions[keyAt]!,p.instructions[valueAt]!,p.instructions[valueAt+1]];
      if(make.opcode!==Op.NEWTABLE||make.a!==site.register||make.b!==0||make.c!==0||make.aux!==0||
         kCall.opcode!==Op.CALL||kCall.c!==2||vCall.opcode!==Op.CALL||vCall.c!==2||
         set?.opcode!==Op.SETTABLE||set.b!==make.a||set.a!==vCall.a||set.c!==kCall.a||
         set.a===set.c||set.a<=make.a||set.c<=make.a)continue;
      const line=lineAt(p,set.pc),makeLine=lineAt(p,make.pc);
      if(line===undefined||makeLine===undefined||makeLine>=line||
         p.instructions.slice(at+1,valueAt+2).some(i=>lineAt(p,i.pc)!==line||m!.jumps.has(i.pc))||
         p.instructions.slice(at+1,valueAt+1).some(i=>i.jumpTarget!==undefined||
           i.defs.includes(make.a)||i.uses.includes(make.a)||
           (i!==kCall&&i!==vCall&&!prep.has(i.opcode))||
           i.pc>kCall.pc&&i.defs.includes(kCall.a)))continue;
      if(p.locals.length){
        const labels=p.locals.filter(l=>l.register===make.a&&l.startPc<=set.pc&&l.endPc>make.pc);
        if(labels.length!==1||labels[0]?.name!==owner.name||labels[0].startPc!==make.pc+make.width||labels[0].endPc<=set.pc)continue;
      }
      const empty:LocalDeclaration={...s,values:[{...table,fields:[]}]};
      const store:Statement={kind:'assign',targets:[{kind:'index',table:ident(owner.name),key:k.values[0]!}],values:[v.values[0]!]};
      changed=true;
      return {...b,statements:[...b.statements.slice(0,before),empty,store,...b.statements.slice(second+1,idx),...b.statements.slice(idx+1)]};
    }
    return b;
  });
  return changed?{...ast,body}:ast;
}

/** Restore a native two-field update whose RHS calls were staged as locals.
 * Both atomically scoped property targets are known before either write.
 * A fixed native packet proves both calls ran first and pins write order,
 * so a metamethod still sees the same two stores in the same order. */
export function recoverNativeParallelRecordWrites(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.instructions.some((i,j)=>i.opcode===Op.SETTABLEKS&&
      p.instructions[j+1]?.opcode===Op.SETTABLEKS&&p.instructions[j-1]?.opcode===Op.CALL)))return ast;
  const {bindings}=analyzeBindings(ast.body), byRead=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const prev=byRead.get(r.node);
    byRead.set(r.node,prev===undefined||prev===b?b:null);
  }
  const maps=new Map<number,{index:Map<number,number>;orig:Map<number,number>;jumps:Set<number>}>();
  function safe(s:Statement|undefined):s is LocalDeclaration {
    return s?.kind==='local'&&s.names.length===1&&s.values.length===1&&!s.debugDeclaration&&
      !s.definition?.debugName&&!s.types?.some(Boolean);
  }
  let changed=false;
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    for(let j=0;j<b.statements.length;j++){
      const [l,r,x,y]=b.statements.slice(j,j+4);
      const xl=x?.kind==='assign'?x.targets[0]:undefined,yl=y?.kind==='assign'?y.targets[0]:undefined;
      if(!safe(l)||!safe(r)||x?.kind!=='assign'||y?.kind!=='assign'||x.targets.length!==1||y.targets.length!==1||
         xl?.kind!=='property'||yl?.kind!=='property'||xl.name===yl.name||x.values.length!==1||y.values.length!==1){
        out.push(b.statements[j]!);continue;
      }
      const owner=byRead.get(xl.object),rhs1=byRead.get(x.values[0]!),rhs2=byRead.get(y.values[0]!);
      const k=invoke(l.values[0]),v=invoke(r.values[0]),s=owner?.declaration;
      const table=s?.kind==='local'?s.values[0]:undefined,site=table?.kind==='table'?table.nativeTableSite:undefined;
      if(!owner||owner!==byRead.get(yl.object)||owner.scope!==b||owner.writes.length||
         !rhs1||!rhs2||rhs1.declaration!==l||rhs2.declaration!==r||rhs1.captured||rhs2.captured||
         rhs1.writes.length||rhs2.writes.length||rhs1.reads.length!==1||rhs2.reads.length!==1||
         !site||k?.evaluation?.ownerProtoId!==site.ownerProtoId||v?.evaluation?.ownerProtoId!==site.ownerProtoId){
        out.push(l);continue;
      }
      const id=site.ownerProtoId,p=raw.prototypes[id],n=normalized.prototypes[id];
      if(!p?.lineInfo||!n||p.instructions.length>18_000){out.push(l);continue;}
      let m=maps.get(id);
      if(!m){m={index:new Map(p.instructions.map((i,j)=>[i.pc,j])),
        orig:new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc])),
        jumps:new Set(p.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]))};maps.set(id,m);}
      const at=m.index.get(m.orig.get(site.pc)??-1),first=m.index.get(m.orig.get(k.evaluation.pc)??-1);
      const second=m.index.get(m.orig.get(v.evaluation.pc)??-1);
      if(at===undefined||first===undefined||second===undefined||first<=at||second<=first||second-first>24||second-at>384){
        out.push(l);continue;
      }
      const allocation=p.instructions[at]!;
      const a=p.instructions[first]!,c=p.instructions[second]!,sx=p.instructions[second+1],sy=p.instructions[second+2];
      const labelX=sx&&p.constants[sx.constantIndex??-1],labelY=sy&&p.constants[sy.constantIndex??-1];
      const line=sx&&lineAt(p,sx.pc);
      if((allocation.opcode!==Op.NEWTABLE&&allocation.opcode!==Op.DUPTABLE)||allocation.a!==site.register||
         a.opcode!==Op.CALL||c.opcode!==Op.CALL||a.c!==2||c.c!==2||a.a===c.a||
         sx?.opcode!==Op.SETTABLEKS||sy?.opcode!==Op.SETTABLEKS||sx.a!==a.a||sy.a!==c.a||
         sx.b!==site.register||sy.b!==site.register||labelX?.kind!=='string'||labelY?.kind!=='string'||
         labelX.value!==xl.name||labelY.value!==yl.name||line===undefined||
         p.instructions.slice(first,second+3).some(i=>lineAt(p,i.pc)!==line||m!.jumps.has(i.pc)||i.jumpTarget!==undefined)||
         p.instructions.slice(at+1,second+3).some(i=>i.defs.includes(site.register))||
         p.instructions.slice(first+1,second+1).some(i=>i.defs.includes(a.a)||i!==c&&!prep.has(i.opcode))){
        out.push(l);continue;
      }
      out.push({kind:'assign',targets:[xl,yl],values:[l.values[0]!,r.values[0]!]});
      j+=3;changed=true;
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return changed?{...ast,body}:ast;
}

/** Two logical locals whose RHS calls run before reverse register moves often
 * emerge as one scratch plus two same-name shadows. Recover the parallel
 * assignment only with both original debug lifetimes and both exact moves. */
export function recoverNativeParallelLocalRenewals(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.locals.length&&p.instructions.some((i,j)=>
    i.opcode===Op.CALL&&p.instructions[j+1]?.opcode===Op.MOVE&&p.instructions[j+2]?.opcode===Op.MOVE)))return ast;
  const {bindings}=analyzeBindings(ast.body), reads=new Map<Expression,LexicalBinding|null>();
  const declarations=new Map<Statement|Expression,LexicalBinding[]>();
  for(const b of bindings){
    const ds=declarations.get(b.declaration)??[];ds.push(b);declarations.set(b.declaration,ds);
    for(const r of b.reads){const prior=reads.get(r.node);reads.set(r.node,prior===undefined||prior===b?b:null);}
  }
  const maps=new Map<number,{index:Map<number,number>;orig:Map<number,number>;jumps:Set<number>}>();
  const decl=(s:Statement|undefined)=>s?.kind==='local'&&s.names.length===1&&s.values.length===1&&s.definition&&
    !s.debugDeclaration&&!s.types?.some(Boolean)?s:undefined;
  let changed=false;
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    for(let j=0;j<b.statements.length;j++){
      const seed=b.statements[j]!,t=decl(b.statements[j+1]),y=decl(b.statements[j+2]),x=decl(b.statements[j+3]);
      if(seed.kind!=='local'||seed.names.length!==2||seed.names[0]===seed.names[1]||!seed.slotDefinitions||
         !t||!y||!x||t.definition?.debugName||x.values[0]?.kind!=='identifier'||
         x.names[0]!==seed.names[0]||y.names[0]!==seed.names[1]){out.push(seed);continue;}
      const ds=declarations.get(seed),tmp=declarations.get(t)?.[0],bx=declarations.get(x)?.[0],by=declarations.get(y)?.[0];
      if(ds?.length!==2||!tmp||!bx||!by||[...ds,tmp,bx,by].some(o=>o.scope!==b||o.captured)||
         tmp.writes.length||tmp.reads.length!==1||reads.get(x.values[0])!==tmp){out.push(seed);continue;}
      const dx=x.definition!,dy=y.definition!,dt=t.definition!, d0=seed.slotDefinitions[0],d1=seed.slotDefinitions[1];
      const id=dx.prototypeId,p=raw.prototypes[id],n=normalized.prototypes[id];
      const c1=invoke(t.values[0]),c2=invoke(y.values[0]);
      if(!p?.lineInfo||!p.locals.length||!n||p.instructions.length>18_000||
         c1?.evaluation?.ownerProtoId!==id||c2?.evaluation?.ownerProtoId!==id||
         !d0||!d1||[dy,dt,d0,d1].some(d=>d.prototypeId!==id)||
         d0.register!==dx.register||d1.register!==dy.register||dx.register===dy.register||
         d0.debugName!==dx.debugName||d1.debugName!==dy.debugName||
         dx.debugName!==seed.names[0]||dy.debugName!==seed.names[1]){out.push(seed);continue;}
      let m=maps.get(id);
      if(!m){m={index:new Map(p.instructions.map((i,j)=>[i.pc,j])),
        orig:new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc])),
        jumps:new Set(p.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]))};maps.set(id,m);}
      const at=(pc:number)=>m!.index.get(m!.orig.get(pc)??-1);
      const first=at(c1.evaluation.pc),second=at(c2.evaluation.pc),ai=at(dx.pc),bi=at(dy.pc),ti=at(dt.pc);
      if(first===undefined||second===undefined||ai!==second+2||bi!==second+1||ti!==first+1||
         second<=ti||second-first>25){out.push(seed);continue;}
      const f=p.instructions[first]!,g=p.instructions[second]!,sx=p.instructions[ai]!,sy=p.instructions[bi]!,scratch=p.instructions[ti]!;
      const line=lineAt(p,sx.pc);
      if(f.opcode!==Op.CALL||g.opcode!==Op.CALL||f.c!==2||g.c!==2||
         sx.opcode!==Op.MOVE||sy.opcode!==Op.MOVE||scratch.opcode!==Op.MOVE||scratch.b!==f.a||
         scratch.a!==dt.register||sx.a!==dx.register||sx.b!==scratch.a||
         sy.a!==dy.register||sy.b!==g.a||[dx.register,dy.register,g.a].includes(scratch.a)||
         line===undefined||p.instructions.slice(first,ai+1).some(i=>lineAt(p,i.pc)!==line||
           m!.jumps.has(i.pc)||i.jumpTarget!==undefined)||
         p.instructions.slice(ti+1,second+1).some(i=>i.defs.includes(scratch.a)||i!==g&&!prep.has(i.opcode))){
        out.push(seed);continue;
      }
      const init0=at(d0.pc),init1=at(d1.pc),label=(reg:number,name:string,writer:number,initial:number|undefined)=>{
        if(initial===undefined||initial>=first)return;
        const endsAt=p.instructions[initial]!.pc+p.instructions[initial]!.width;
        const options=p.locals.filter(l=>l.register===reg&&l.name===name&&
          l.startPc>=endsAt&&l.startPc<=f.pc&&l.endPc>writer);
        return options.length===1?options[0]:undefined;
      };
      const lx=label(dx.register,seed.names[0]!,sx.pc,init0),ly=label(dy.register,seed.names[1]!,sy.pc,init1);
      if(!lx||!ly||lx.startPc!==ly.startPc||lx.endPc!==ly.endPc){out.push(seed);continue;}
      out.push(seed,{kind:'assign',targets:[ident(seed.names[0]!),ident(seed.names[1]!)],values:[t.values[0]!,y.values[0]!]});
      j+=3;changed=true;
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return changed?{...ast,body}:ast;
}
