import {isValidIdentifier} from "./Naming.js";
import {analyzeBindings} from "../analysis/Bindings.js";
import {ident, lit, type Chunk, type Expression, type FunctionDeclaration, type FunctionExpression, type Statement} from "../ast/Ast.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {BytecodeModule, Prototype} from "../decode/Prototype.js";

type Fn = FunctionExpression | FunctionDeclaration;
type Scalar = boolean | number | string | null;
function scalar(i:DecodedInstruction|undefined,p:Prototype):Scalar|undefined {
  if (i?.opcode===Opcode.LOADN) return i.d;
  if (i?.opcode===Opcode.LOADNIL) return null;
  if (i?.opcode===Opcode.LOADB && i.c===0) return i.b!==0;
  if (i?.opcode!==Opcode.LOADK && i?.opcode!==Opcode.LOADKX) return;
  const k=p.constants[i.constantIndex??-1];
  if (k?.kind==="number" && Number.isFinite(k.value)) return k.value;
  if (k?.kind==="string" || k?.kind==="boolean") return k.value;
  if (k?.kind==="nil") return null;
}
function localClosure(s:Statement|undefined):{name:string;fn:Fn}|undefined {
  if (s?.kind==="function-decl" && s.local) return {name:s.name,fn:s};
  if (s?.kind==="local" && s.names.length===1 && s.values.length===1 && s.values[0]?.kind==="function-expr")
    return {name:s.names[0]!,fn:s.values[0]};
}

function closureAt(stmts:readonly Statement[],index:number) {
  const declaration=stmts[index], direct=localClosure(declaration);
  if(direct)return {...direct,owner:declaration!,definition:declaration!,next:index+1};
  const assigned=stmts[index+1];
  if(declaration?.kind!=="local" || declaration.names.length!==1 || declaration.values.length) return;
  const name=declaration.names[0]!;
  if(assigned?.kind==="function-decl" && !assigned.local && assigned.name===name)
    return {name,fn:assigned,owner:declaration,definition:assigned,next:index+2};
  if(assigned?.kind==="assign" && assigned.targets.length===1 && assigned.targets[0]?.kind==="identifier" &&
      assigned.targets[0].name===name && assigned.values.length===1 && assigned.values[0]?.kind==="function-expr")
    return {name,fn:assigned.values[0],owner:declaration,definition:assigned,next:index+2};
}

/** Recover a call that originally produced two closures over the same new
 * cell, when the native compiler has inlined the whole creation sequence.
 * Matching prototype IDs, capture vectors, scalar inputs and the explicit
 * cell close make this a proof about identity, not about similar bodies. */
export function restoreNativeClosureTuples(ast:Chunk,module:BytecodeModule,raw?:BytecodeModule):void {
  const body=ast.body, stmts=body.statements, main=module.prototypes[module.mainProtoId];
  if (!main || !stmts.some(s=>s.kind==="function-decl"&&s.local&&s.creationSite?.ownerProtoId===main.id) ||
      !main.instructions.some(i=>i.opcode===Opcode.CLOSEUPVALS) || main.instructions.length>4096 ||
      !main.childProtoIds.some(id=> {
        const child=module.prototypes[id], ops=child?.instructions;
        return !!ops && ops.length<=32 && ops.at(-1)?.opcode===Opcode.RETURN && ops.at(-1)?.b===3 &&
          ops.filter(i=>i.opcode===Opcode.NEWCLOSURE).length===2;
      })) return;
  const ops=main.instructions, rawMain=raw?.prototypes[main.id];
  const {bindings,globals}=analyzeBindings(body);
  if (["getfenv","setfenv","_G","debug"].some(name=>globals.has(name))) return;
  const targets=ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]);
  const byPC=new Map(ops.map((op,i)=>[op.pc,i]));
  const literal=(e:Expression|undefined)=>e?.kind==="literal"?e.value:undefined;
  const closes = (i:DecodedInstruction|undefined,cell:number)=>i?.opcode===Opcode.CLOSEUPVALS && i.a===cell;
  const factoryDecls=stmts.flatMap((s,index)=>s.kind==="function-decl"&&s.local&&s.creationSite?.ownerProtoId===main.id&&
    !s.isVararg&&s.params.length<=3 ? [{s,index}] : []);
  for (const {s:f,index:fi} of factoryDecls) {
    const owner=ops[byPC.get(f.creationSite!.pc)??-1];
    const closure=owner?.opcode===Opcode.DUPCLOSURE ? main.constants[owner.d] : undefined;
    const childId=closure?.kind==="closure"?closure.protoId:owner?.opcode===Opcode.NEWCLOSURE?main.childProtoIds[owner.d]:undefined;
    const factory=childId===undefined?undefined:module.prototypes[childId];
    if (!factory || factory.numUpvalues || factory.numParams!==f.params.length ||
        factory.instructions.some(i=>i.jumpTarget!==undefined)) continue;
    const own=bindings.filter(b=>b.declaration===f&&b.scope===body);
    if (own.length!==1 || own[0]!.writes.length || own[0]!.reads.length ||
        bindings.some(b=>b!==own[0] && b.scope===body && b.name===f.name)) continue;

    const native=factory.instructions, first=native[0], initialize=f.body.statements[0];
    if (!first || initialize?.kind!=="local" || initialize.names.length!==1 || initialize.values.length!==1 ||
        f.body.statements.at(-1)?.kind!=="return" || first.a<factory.numParams) continue;
    const cell=first.a, seedSource=initialize.values[0];
    const seedParam=first.opcode===Opcode.MOVE&&first.b<factory.numParams ? first.b : undefined;
    const seedLiteral=scalar(first,factory);
    if (seedParam===undefined ? seedLiteral===undefined||!Object.is(literal(seedSource),seedLiteral) :
        seedSource?.kind!=="identifier"||seedSource.name!==f.params[seedParam]) continue;
    const birth:Array<{id:number; reg:number; captures:DecodedInstruction[]}>=[]; let at=1;
    for (let n=0;n<2;n++) {
      const c=native[at]; if(c?.opcode!==Opcode.NEWCLOSURE || c.a===cell || c.a<factory.numParams) break;
      const id=factory.childProtoIds[c.d], child=id===undefined?undefined:module.prototypes[id];
      if(id===undefined || !child?.numUpvalues)break;
      const captures=native.slice(at+1,at+1+child.numUpvalues);
      if(captures.length!==child.numUpvalues || captures.some(i=>i.opcode!==Opcode.CAPTURE ||
        !(i.capture?.type===CaptureType.REF && i.capture.source===cell ||
          i.capture?.type===CaptureType.VAL && i.capture.source<factory.numParams)) ||
          !captures.some(i=>i.capture?.type===CaptureType.REF))break;
      birth.push({id,reg:c.a,captures}); at+=1+captures.length;
    }
    if(birth.length!==2 || birth[1]!.reg!==birth[0]!.reg+1)continue;
    const factoryPost=scalar(native[at],factory);
    const writesCell=factoryPost!==undefined&&native[at]?.a===cell;
    if(writesCell)at++;
    const end=native[at+1];
    if(!closes(native[at],cell) || end?.opcode!==Opcode.RETURN || end.b!==3 || end.a!==birth[0]!.reg || at+2!==native.length)continue;

    const returns=f.body.statements.at(-1);
    if(returns?.kind!=="return" || returns.values.length!==2) continue;
    const producers=new Set<Statement>(); let badReturns=false;
    for(const [n,v] of returns.values.entries()){
      const declared=v.kind==="identifier"?f.body.statements.map((_,i)=>closureAt(f.body.statements,i))
        .find(s=>s?.name===v.name):undefined;
      const node=v.kind==="function-expr"?v:declared?.fn;
      const expectedPC=native[n===0?1:2+birth[0]!.captures.length]?.pc;
      if(!node||node.creationSite?.ownerProtoId!==factory.id||node.creationSite.pc!==expectedPC){badReturns=true;break;}
      if(declared){producers.add(declared.owner);producers.add(declared.definition);}
    }
    if(badReturns)continue;
    const extra=f.body.statements.slice(1,-1).filter(s=>!producers.has(s));
    if(extra.length!==Number(writesCell)|| extra.some(s=>s.kind!=="assign"||s.targets.length!==1||
      s.targets[0]?.kind!=="identifier"||s.targets[0].name!==initialize.names[0]||
      s.values.length!==1||!Object.is(literal(s.values[0]),factoryPost)))continue;

    for(let i=fi+1;i+2<stmts.length;i++) {
      const seed=stmts[i], a=closureAt(stmts,i+1), b=a&&closureAt(stmts,a.next);
      if(seed?.kind!=="local"||seed.names.length!==1||seed.values.length!==1||!seed.definition||
        seed.definition.prototypeId!==main.id||!a||!b||a.name===b.name||
        a.fn.creationSite?.ownerProtoId!==main.id||b.fn.creationSite?.ownerProtoId!==main.id)continue;
      const rootCell=seed.definition.register;
      const begin=ops.findIndex(op=>(op.originalPc??op.pc)===seed.definition!.pc && op.a===rootCell);
      const rootInit=scalar(ops[begin],main);
      if(rootInit===undefined||!Object.is(rootInit,literal(seed.values[0]))||
        (seedParam===undefined&&!Object.is(rootInit,seedLiteral)))continue;
      const reads=bindings.filter(x=>x.declaration===seed&&x.scope===body);
      if(reads.length!==1||!reads[0]!.captured)continue;
      const rootPost=writesCell?stmts[b.next]:undefined;
      if(writesCell && (rootPost?.kind!=="assign"||rootPost.targets.length!==1||rootPost.values.length!==1||
        !reads[0]!.writes.some(w=>w.node===rootPost.targets[0])||!Object.is(literal(rootPost.values[0]),factoryPost)))continue;
      const owned=new Set<object>();
      const visit=(v:unknown)=>{if(!v||typeof v!=="object"||owned.has(v))return;
        owned.add(v);for(const child of Object.values(v))visit(child);};
      visit(a.fn.body);visit(b.fn.body);visit(rootPost);
      if(![...reads[0]!.reads,...reads[0]!.writes].every(r=>owned.has(r.node)))continue;

      const values=new Map<number,Scalar>([[rootCell,rootInit]]), args=new Map<number,Scalar>();
      if(seedParam!==undefined)args.set(seedParam,rootInit);
      const rootReturns:number[]=[];
      let cursor=begin+1, ok=true;
      for(const [n,inner] of [a,b].entries()){
        const next=byPC.get(inner.fn.creationSite!.pc)??-1, plan=birth[n]!;
        if(next<cursor||next-cursor>8){ok=false;break;}
        while(cursor<next){
          const load=ops[cursor++]!, known=scalar(load,main);
          if(known===undefined||load.a===rootCell||rootReturns.includes(load.a)){ok=false;break;}
          values.set(load.a,known);
        }
        const create=ops[cursor++];
        if(!ok||create?.opcode!==Opcode.NEWCLOSURE||main.childProtoIds[create.d]!==plan.id||
            create.a===rootCell || rootReturns.includes(create.a)){ok=false;break;}
        rootReturns.push(create.a);
        values.delete(create.a);
        for(const expected of plan.captures){
          const found=ops[cursor++]?.capture;
          if(!found||found.type!==expected.capture!.type){ok=false;break;}
          if(found.type===CaptureType.REF){if(found.source!==rootCell)ok=false;}
          else {
            const param=expected.capture!.source,input=values.get(found.source);
            if(input===undefined||args.has(param)&&!Object.is(args.get(param),input))ok=false;
            else args.set(param,input);
          }
        }
        if(!ok)break;
      }
      if(!ok||args.size!==factory.numParams)continue;
      if(writesCell){
        const write=ops[cursor++];
        if(write?.a!==rootCell||!Object.is(scalar(write,main),factoryPost))continue;
      }
      const count=b.next-i+Number(writesCell);
      let resultSlots=rootReturns;
      // The inliner may move both closures into result slots before
      // detaching the cell. Any surviving ordinary source alias stays put.
      if(ops[cursor]?.opcode===Opcode.MOVE) {
        const left=ops[cursor], right=ops[cursor+1];
        if(left?.opcode!==Opcode.MOVE||right?.opcode!==Opcode.MOVE||left.b!==rootReturns[0]||right.b!==rootReturns[1]||
          left.a===right.a||[rootCell,...rootReturns].includes(left.a)||[rootCell,...rootReturns].includes(right.a))continue;
        resultSlots=[left.a,right.a];
        cursor+=2;
      }
      const close=ops[cursor];
      if(!closes(close,rootCell)||targets.some(pc=>pc>ops[begin]!.pc&&pc<=close!.pc))continue;
      const operands=f.params.map((_,index)=>lit(args.get(index)!));
      let names=[a.name,b.name];
      // The inlined closures can acquire both original names only after
      // the shared cell closes. Bind these names to the proven result
      // slots, not to the synthetic closure-literal declaration labels.
      const rawClose=rawMain?.instructions.find(op=>op.pc===(close!.originalPc??close!.pc));
      if(rawMain?.lineInfo&&closes(rawClose,rootCell)){
        const opening=rawClose!.pc+rawClose!.width;
        const labels=resultSlots.map(reg=>rawMain.locals.filter(l=>l.register===reg&&
          l.startPc===opening&&l.endPc>opening));
        if(labels.every(ls=>ls.length===1)&&labels[0]![0]!.endPc===labels[1]![0]!.endPc){
          const sources=[a,b].map(q=>bindings.filter(bind=>bind.declaration===q.owner&&
            bind.scope===body&&bind.name===q.name));
          const desired=labels.map(ls=>ls[0]!.name);
          const typeWords=new Set<string>();
          const stack:unknown[]=[ast.body];
          let budget=50_000;
          while(stack.length&&budget-->0){
            const node=stack.pop();
            if(!node||typeof node!=="object")continue;
            for(const [k,v] of Object.entries(node)){
              if(["types","paramTypes","returnType","genericParams","varargType"].includes(k)){
                for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
                  for(const w of t.match(/[A-Za-z_]\w*/g)??[])typeWords.add(w);
              }else stack.push(v);
            }
          }
          const unique=desired[0]!==desired[1]&&sources.every(xs=>xs.length===1)&&!stack.length&&
            desired.every((name,index)=>isValidIdentifier(name)&&
              (name===names[index]||!globals.has(name)&&!typeWords.has(name)&&
               !typeWords.has(names[index]!)&&!bindings.some(x=>x.name===name)))&&
            sources.every(xs=>[...xs[0]!.reads,...xs[0]!.writes].every(r=>!r.declarationRoot));
          if(unique){
            for(const [n,ls] of sources.entries())
              for(const ref of [...ls[0]!.reads,...ls[0]!.writes])ref.node.name=desired[n]!;
            names=desired;
          }
        }
      }
      stmts.splice(i,count,{kind:"local",names,values:[
        {kind:"call",callee:ident(f.name),args:operands,open:true},
      ]});
      return;
    }
  }
}
