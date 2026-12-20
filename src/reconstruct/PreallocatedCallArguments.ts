import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement,type TableExpression} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

const allocs=new Set([Opcode.NEWTABLE,Opcode.DUPTABLE]);
const lookups=new Set([Opcode.GETUPVAL,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.MOVE]);
const scalar=(p:Prototype,i:DecodedInstruction):number|string|boolean|null|undefined=>{
  if(i.opcode===Opcode.LOADN)return i.d;
  if(i.opcode===Opcode.LOADNIL)return null;
  if(i.opcode===Opcode.LOADB&&i.c===0)return i.b!==0;
  const c=i.opcode===Opcode.LOADK?p.constants[i.d]:i.opcode===Opcode.LOADKX?p.constants[i.aux??-1]:undefined;
  return c?.kind==="number"||c?.kind==="boolean"||c?.kind==="string"?c.value:c?.kind==="nil"?null:undefined;
};
const fieldName=(f:TableExpression["fields"][number])=>f.name??(f.key?.kind==="literal"&&typeof f.key.value==="string"?f.key.value:undefined);
const initialKind=(t:TableExpression)=>t.fields.every(f=>!f.key&&!f.name)?"array":
  t.fields.every(f=>fieldName(f)!==undefined)?"dictionary":undefined;
function endOfTable(p:Prototype,start:number,t:TableExpression,reg=t.nativeTableSite?.register,depth=0):number|undefined {
  const a=p.instructions[start],site=t.nativeTableSite;
  if(!a||reg===undefined||a.a!==reg||depth>4||t.fields.length<1||t.fields.length>24||
    site&&(site.ownerProtoId!==p.id||site.pc!==a.pc||site.register!==reg)||
    !t.fields.every(f=>f.value.kind==="literal"||f.value.kind==="table"))return;
  const role=initialKind(t);
  let cursor=start+1;
  const valueEnd=(v:Expression,at:number,register:number)=>{
    const i=p.instructions[at];
    if(!i||i.a!==register)return;
    if(v.kind==="table")return endOfTable(p,at,v,register,depth+1);
    if(v.kind==="literal"&&Object.is(scalar(p,i),v.value))return at;
  };
  if(role==="array"&&a.opcode===Opcode.NEWTABLE){
    for(let k=0;k<t.fields.length;k++){
      const stop=valueEnd(t.fields[k]!.value,cursor,a.a+1+k);
      if(stop===undefined)return;
      cursor=stop+1;
    }
    // Exact slots are ascending. Nested scratch registers are above the
    // value being constructed, so cannot clobber an earlier sibling.
    const fill=p.instructions[cursor];
    if(fill?.opcode!==Opcode.SETLIST||fill.a!==a.a||fill.b!==a.a+1||fill.c!==t.fields.length+1||fill.aux!==1)return;
    return cursor;
  }
  if(role!=="dictionary"||a.opcode!==Opcode.DUPTABLE)return;
  const t0=p.constants[a.d];
  if(t0?.kind==="table"){
    if(t0.keys.length!==t.fields.length)return;
    for(let k=0;k<t.fields.length;k++){
      const loadKey=p.instructions[cursor],nativeKey=p.constants[t0.keys[k]!],f=t.fields[k]!;
      if(!loadKey||nativeKey?.kind!=="string"||nativeKey.value!==fieldName(f)||
        loadKey.opcode!==Opcode.LOADK||scalar(p,loadKey)!==nativeKey.value||loadKey.a!==a.a+1)return;
      const stop=valueEnd(f.value,cursor+1,a.a+2),store=stop===undefined?undefined:p.instructions[stop+1];
      if(stop===undefined||store?.opcode!==Opcode.SETTABLE||store.a!==a.a+2||store.b!==a.a||store.c!==loadKey.a)return;
      cursor=stop+2;
    }
    return cursor-1;
  }
  if(t0?.kind!=="tableWithConstants"||t0.entries.length!==t.fields.length)return;
  for(let k=0;k<t.fields.length;k++){
    const {key,value}=t0.entries[k]!,name=p.constants[key],atom=p.constants[value],f=t.fields[k]!;
    if(name?.kind!=="string"||name.value!==fieldName(f))return;
    if(f.value.kind==="table"){
      if(value!==-1)return;
      const stop=valueEnd(f.value,cursor,a.a+1),store=stop===undefined?undefined:p.instructions[stop+1];
      const member=store?.constantIndex===undefined?undefined:p.constants[store.constantIndex];
      if(stop===undefined||store?.opcode!==Opcode.SETTABLEKS||store.a!==a.a+1||store.b!==a.a||
        member?.kind!=="string"||member.value!==name.value)return;
      cursor=stop+2;
    }else if(f.value.kind!=="literal"||
      atom?.kind!=="boolean"&&atom?.kind!=="number"&&atom?.kind!=="string"||!Object.is(atom.value,f.value.value))return;
  }
  return cursor-1;
}

/** Inline literals hide the original allocation/CALL ordering when debug
 * stripping removes locals. Restore private literal arguments whose entire
 * allocations were completed before the native callee lookup. */
export function recoverPreallocatedCallArguments(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(i=>allocs.has(i.opcode))&&p.instructions.some(i=>i.opcode===Opcode.MOVE)))return ast;
  // Names are only needed after a candidate's bytecode packet is proved.
  // If the inventory exceeds its original budget, decline the whole pass
  // before publishing any edit as before. Always scan the untouched AST.
  const collectOccupied=():Set<string>|undefined=>{
    const symbols=analyzeBindings(ast.body), occupied=new Set([...symbols.globals,...symbols.bindings.map(b=>b.name)]);
    const nodes:unknown[]=[ast.body];let fuel=100_000;
    while(nodes.length){
      if(fuel--===0)return;
      const n=nodes.pop();if(!n||typeof n!=="object")continue;
      for(const [k,v] of Object.entries(n)){
        if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
          for(const s of Array.isArray(v)?v:[v])if(typeof s==="string")
            for(const id of s.match(/[A-Za-z_]\w*/g)??[])occupied.add(id);
        }else nodes.push(v);
      }
    }
    return occupied;
  };
  let occupied:Set<string>|null|undefined;
  const rawLocations=new Map<number,Map<number,number>>();
  const body=rewriteBlocks(ast.body,b=>{
    const statements:Statement[]=[], used=new Set<string>();let changed=false;
    for(const st of b.statements){
      const call=st.kind==="local"&&st.values.length===1&&st.names.length===1?st.values[0]:
        st.kind==="expression-stmt"?st.expression:undefined;
      if(call?.kind!=="call"||call.open||call.callee.kind!=="identifier"||!call.evaluation||
        !call.args.some(arg=>arg.kind==="table"&&arg.nativeTableSite)){
        statements.push(st);continue;
      }
      const ev=call.evaluation,p=raw.prototypes[ev.ownerProtoId],n=module.prototypes[ev.ownerProtoId];
      if(!p?.lineInfo||!n){statements.push(st);continue;}
      let coords=rawLocations.get(p.id);
      if(!coords){coords=new Map(p.instructions.map((i,k)=>[i.pc,k]));rawLocations.set(p.id,coords);}
      const rawIndex=(pc:number|undefined)=>{
        if(pc===undefined)return;
        const row=n.instructions.find(i=>i.pc===pc);
        return row&&coords.get(row.originalPc??row.pc);
      };
      const finder=rawIndex(ev.operandPcs[0]), end=rawIndex(ev.pc);
      const lookup=finder===undefined?undefined:p.instructions[finder],invoke=end===undefined?undefined:p.instructions[end];
      if(finder===undefined||end===undefined||finder>=end||!lookup||!lookups.has(lookup.opcode)||
        !invoke||invoke.opcode!==Opcode.CALL&&invoke.opcode!==Opcode.CALLFB||invoke.a!==lookup.a||invoke.b!==call.args.length+1){
        statements.push(st);continue;
      }
      const want: {pos:number;value:TableExpression;start:number;stop:number;reg:number;role:string}[]=[];
      for(const [pos,expr] of call.args.entries()){
        if(expr.kind!=="table"||expr.nativeTableSite?.ownerProtoId!==p.id)continue;
        const start=coords.get(expr.nativeTableSite.pc);
        if(start===undefined||start>=finder||rawIndex(ev.operandPcs[pos+1])!==start)continue;
        const stop=endOfTable(p,start,expr),role=initialKind(expr);
        const line=lineAt(p,expr.nativeTableSite.pc), callLine=lineAt(p,invoke.pc);
        if(stop===undefined||!role||stop>=finder||line===undefined||callLine===undefined||line>=callLine||
          p.locals.some(l=>l.register===expr.nativeTableSite!.register&&
            l.startPc<=invoke.pc&&l.endPc>expr.nativeTableSite!.pc))continue;
        want.push({pos,value:expr,start,stop,reg:expr.nativeTableSite.register,role});
      }
      const order=want.slice().sort((x,y)=>x.start-y.start);
      const first=order[0]?.start;
      if(first===undefined||finder-first>192||order.at(-1)!.stop!==finder-1||order.some((x,k)=>k>0&&order[k-1]!.stop+1!==x.start)||
        new Set(order.map(x=>x.reg)).size!==order.length||
        p.instructions.some(x=>x.jumpTarget!==undefined&&x.jumpTarget>=p.instructions[first]!.pc&&x.jumpTarget<=invoke.pc)){
        statements.push(st);continue;
      }
      const packet=p.instructions.slice(finder,end);
      const proven=order.every(t=>{
        const r=invoke.a+t.pos+1;
        const selected=packet.filter(i=>i.uses.includes(t.reg));
        return selected.length===1&&selected[0]!.opcode===Opcode.MOVE&&selected[0]!.a===r&&selected[0]!.b===t.reg&&
          packet.filter(i=>i.defs.includes(r)).length===1&&!packet.some(i=>i.defs.includes(t.reg))&&
          !p.instructions.slice(t.stop+1,finder).some(i=>i.defs.includes(t.reg)||i.uses.includes(t.reg));
      });
      if(!proven){statements.push(st);continue;}
      if(occupied===undefined)occupied=collectOccupied()??null;
      if(!occupied){statements.push(st);continue;}
      const named=new Map<number,string>();
      for(const item of order){
        let id=item.role;
        for(let i=2;occupied.has(id)||used.has(id);i++)id=item.role+i;
        used.add(id);named.set(item.pos,id);
        statements.push({kind:"local",names:[id],values:[item.value]});
      }
      const updated:Expression={...call,args:call.args.map((e,k)=>named.has(k)?ident(named.get(k)!):e)};
      if(st.kind==="local")statements.push({...st,values:[updated]});
      else if(st.kind==="expression-stmt")statements.push({...st,expression:updated});
      changed=true;
    }
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
