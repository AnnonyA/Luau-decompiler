import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks,rewriteExpression} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import {isValidIdentifier} from "./Naming.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

const plain=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
const literalOp=(op:Opcode)=>op===Opcode.LOADK||op===Opcode.LOADKX;
const callOp=(op:Opcode)=>op===Opcode.CALL||op===Opcode.CALLFB;

/** Some native constructor-field calls are spilled before their private table.
 * Move only a contiguous synthetic prefix back into its actual field lanes.
 * Every lane keeps its lookup, one scalar result and original ordered store. */
export function recoverNativeRecordCallPrefix(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const readOwners=new Map<Expression,LexicalBinding|null>(),singleRead=new Map<Expression,LexicalBinding>();
  for(const b of bindings){
    for(const {node} of b.reads){
      const old=readOwners.get(node);readOwners.set(node,old===undefined||old===b?b:null);
    }
    if(!b.captured&&!b.writes.length&&b.reads.length===1)singleRead.set(b.reads[0]!.node,b);
  }
  // Repeated constructor sites share the same prototypes. Index the first
  // instruction for each PC, exactly as the former find/findIndex scans.
  const indices=new WeakMap<Prototype,Map<number,number>>();
  const atPc=(p:Prototype,pc:number):number=>{
    let byPc=indices.get(p);
    if(!byPc){
      byPc=new Map();
      for(const [i,op] of p.instructions.entries())if(!byPc.has(op.pc))byPc.set(op.pc,i);
      indices.set(p,byPc);
    }
    return byPc.get(pc)??-1;
  };
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    for(const stmt of b.statements){
      const restored=(()=>{
        if((stmt.kind!=="local"&&stmt.kind!=="return")||stmt.values.length!==1||!out.length||
          stmt.kind==="local"&&stmt.names.length!==1)return;
        const root=plain(stmt.values[0]!);
        const outer=root.kind==="call"&&root.callee.kind==="identifier"&&!root.open?root:undefined;
        const table=outer?.args[0]??root;
        if(table.kind!=="table"||table.fields.length<2||table.fields.length>24||!table.nativeTableSite)return;
        const site=table.nativeTableSite,p=raw.prototypes[site.ownerProtoId],n=normalized.prototypes[site.ownerProtoId];
        if(!p?.lineInfo||!n)return;
        const origin=(pc:number)=>{const i=n.instructions[atPc(n,pc)];return i?.originalPc??i?.pc;};
        const at=atPc(p,site.pc),allocate=p.instructions[at];
        if(allocate?.opcode!==Opcode.DUPTABLE||allocate.a!==site.register)return;
        const templ=p.constants[allocate.d];
        const entries=templ?.kind==="table"?templ.keys.map(key=>({key,value:-1})):
          templ?.kind==="tableWithConstants"?templ.entries:undefined;
        if(!entries||entries.length!==table.fields.length||new Set(entries.map(e=>e.key)).size!==entries.length)return;
        const reg=allocate.a,fields=table.fields.slice(),lifted:Statement[]=[];
        let cursor=at+1,prefix=true;
        for(const [idx,field] of table.fields.entries()){
          const e=entries[idx]!,key=p.constants[e.key];
          const label=field.name??(field.key?.kind==="literal"?field.key.value:undefined);
          if(key?.kind!=="string"||label!==key.value||!isValidIdentifier(key.value)||field.list)return;
          if(e.value>=0){
            const c=p.constants[e.value],v=field.value;
            if(!c||!("value" in c)||v.kind!=="literal"||!Object.is(c.value,v.value))return;
            continue;
          }
          const owner=singleRead.get(field.value),source=owner?.declaration;
          const lift=prefix&&owner&&readOwners.get(field.value)===owner&&owner.scope===b&&
            owner.reads[0]?.statement===stmt&&source?.kind==="local"&&source.names.length===1&&source.values.length===1&&
            !source.definition?.debugName&&!source.debugDeclaration&&!source.types?.some(Boolean)&&!source.slotDefinitions;
          const value=plain(lift?source.values[0]!:field.value);
          if(value.kind!=="call"||value.open||value.callee.kind!=="property"||
            value.callee.object.kind!=="identifier"||value.args.length!==1||
            value.args[0]?.kind!=="literal"||typeof value.args[0].value!=="string"||
            value.evaluation?.ownerProtoId!==p.id)return;
          const first=p.instructions[cursor];
          const keyed=!!first&&literalOp(first.opcode);
          const start=cursor+Number(keyed);
          const [get,arg,call,set]=p.instructions.slice(start,start+4);
          if(!get||!arg||!call||!set)return;
          const member=p.constants[get.constantIndex??-1],literal=p.constants[arg.constantIndex??-1],
            line=lineAt(p,get.pc);
          if(get.opcode!==Opcode.GETTABLEKS||get.a!==reg+(keyed?2:1)||get.b>=reg||
            member?.kind!=="string"||member.value!==value.callee.name||
            !literalOp(arg.opcode)||arg.a!==get.a+1||
            literal?.kind!=="string"||!Object.is(literal.value,value.args[0].value)||
            !callOp(call.opcode)||call.b!==2||call.c!==2||call.a!==get.a||origin(value.evaluation.pc)!==call.pc||
            set.a!==call.a||set.b!==reg||
            (keyed?(first!.a!==reg+1||first!.constantIndex!==e.key||lineAt(p,first!.pc)!==line||
              set.opcode!==Opcode.SETTABLE||set.c!==first!.a):
              set.opcode!==Opcode.SETTABLEKS||set.constantIndex!==e.key)||
            line===undefined||line!==lineAt(p,arg.pc)||line!==lineAt(p,call.pc)||line!==lineAt(p,set.pc)||
            p.locals.some(l=>l.register===call.a&&l.startPc<=set.pc&&l.endPc>get.pc))return;
          if(lift)lifted.push(source);
          else prefix=false;
          fields[idx]={name:key.value,value};
          cursor=start+4;
        }
        if(!lifted.length||lifted.some((x,i)=>out[out.length-lifted.length+i]!==x)||
          p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>allocate.pc&&i.jumpTarget<=p.instructions[cursor-1]!.pc))return;
        if(outer){
          // A regular lexical callee load is unobservable. In particular no
          // __index, global/import evaluation or open argument can move.
          const own=readOwners.get(outer.callee),mv=p.instructions[at-1];
          const callPc=outer.evaluation&&origin(outer.evaluation.pc);
          const invoke=callPc===undefined?undefined:p.instructions[atPc(p,callPc)];
          if(!own||own.writes.length||outer.evaluation?.ownerProtoId!==p.id||
            mv?.opcode!==Opcode.MOVE||mv.a!==reg-1||mv.b>=mv.a||
            !invoke||invoke.a!==mv.a||!callOp(invoke.opcode)||
            invoke.b!==outer.args.length+1||
            outer.args.slice(1).some(e=>e.kind!=="literal"))return;
        }else if(stmt.kind!=="return")return;
        const rebuilt={...table,fields};
        const result=outer?{...outer,args:[rebuilt,...outer.args.slice(1)]}:rebuilt;
        return {count:lifted.length,stmt:{...stmt,values:[rewriteExpression(stmt.values[0]!,e=>e===root?result:e)]}};
      })();
      if(restored){
        out.splice(out.length-restored.count,restored.count,restored.stmt);
      }else out.push(stmt);
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return body===ast.body?ast:{...ast,body};
}
