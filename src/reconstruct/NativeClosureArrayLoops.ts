import {analyzeBindings,replaceReferences} from "../analysis/Bindings.js";
import {block,ident,lit,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {NameAllocator} from "./Naming.js";

type Local=Extract<Statement,{kind:"local"}>;
function lane(seed:Statement|undefined, binding:Statement|undefined){
  if(seed?.kind!=="local"||seed.names.length!==1||seed.values.length!==1||!seed.definition||
     seed.values[0]?.kind!=="literal"||typeof seed.values[0].value!=="number"||
     binding?.kind!=="local"||binding.names.length!==1||binding.values.length!==1)return;
  const fn=binding.values[0], name=seed.names[0]!;
  if(fn?.kind!=="function-expr"||fn.closureIdentity||!fn.creationSite||fn.params.length!==1||fn.isVararg||
     fn.params[0]===name||fn.body.statements.length!==2)return;
  const [update,ret]=fn.body.statements, param=fn.params[0];
  if(update?.kind!=="compound-assign"||update.op!=="+"||update.target.kind!=="identifier"||
     update.target.name!==name||update.value.kind!=="identifier"||update.value.name!==param||
     ret?.kind!=="return"||ret.values.length!==1)return;
  const sum=ret.values[0]!;
  if(sum.kind!=="binary"||sum.op!=="+")return;
  const reversed=sum.right.kind==="literal", index=reversed?sum.right:sum.left,cell=reversed?sum.left:sum.right;
  if(index.kind!=="literal"||typeof index.value!=="number"||
     cell.kind!=="identifier"||cell.name!==name)return;
  return {seed,binding,fn,index,coefficient:seed.values[0].value,reversed,update,ret,cell};
}

/** Restore a native numeric loop unrolled into fresh closures in consecutive
 * slots. The same child code and original per-iteration REF closes/VAL
 * induction values must be proven, not guessed from similar-looking code. */
export function restoreNativeClosureArrayLoops(ast:Chunk,mod:BytecodeModule):Chunk{
  if(!mod.prototypes.some(p=>p.lineInfo&&p.instructions.length>=35))return ast;
  const {globals,bindings}=analyzeBindings(ast.body);
  const allocated=new NameAllocator([...globals,...bindings.map(b=>b.name)]);
  const owners=new Map(bindings.map(b=>[b.declaration,b]));
  const cache=new Map<number,ReturnType<typeof build>>();
  function build(id:number){
    const p=mod.prototypes[id]!,raw=normalizationSource(p);
    const ops=raw.instructions;
    const index=new Map(ops.map((op,i)=>[op.pc,i]));
    const norm=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const targets=new Set(ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
    return {raw,ops,targets,at:(pc:number)=>index.get(norm.get(pc)??-1),index};
  }
  let changes=0;
  const body=rewriteBlocks(ast.body,b=>{
    if(changes>=32)return b;
    const statements=[...b.statements];
    let changed=false;
    for(let i=4;i<statements.length;i++){
      const s=statements[i]!;
      if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||s.types?.some(Boolean))continue;
      const table=s.values[0]!,name=s.names[0]!;
      if(table.kind!=="table"||!table.allocationSite||table.fields.length<2||table.fields.length>8||
         table.fields.some(f=>f.key||f.name||f.value.kind!=="identifier"))continue;
      const site=table.allocationSite, n=table.fields.length;
      if(!mod.prototypes[site.ownerProtoId])continue;
      if(!cache.has(site.ownerProtoId))cache.set(site.ownerProtoId,build(site.ownerProtoId));
      const {raw,ops,at,index,targets}=cache.get(site.ownerProtoId)!;
      if(!raw.lineInfo||raw.maxStackSize>176)continue;
      const init=at(site.pc), initial=init===undefined?undefined:ops[init];
      if(init===undefined||initial?.opcode!==Opcode.NEWTABLE||initial.a!==site.register||
         targets.has(initial.pc)||initial.jumpTarget!==undefined)continue;
      const groups:NonNullable<ReturnType<typeof lane>>[]=[];
      let end=i, gap:Local|undefined;
      const possibleGap=statements[end-1];
      if(possibleGap?.kind==="local"&&possibleGap.values[0]?.kind==="identifier"){
        gap=possibleGap;end--;
      }
      const begin=end-n*2;
      if(begin<0)continue;
      let cursor=init+1, sourceLine:number|undefined, stateLine:number|undefined, protoD:number|undefined;
      let coef:number|undefined;
      for(let j=0;j<n;j++){
        const g=lane(statements[begin+j*2],statements[begin+j*2+1]);
        if(!g||g.seed.names[0]===name||g.fn.creationSite!.ownerProtoId!==raw.id||g.index.value!==j+1)break;
        const bind=owners.get(g.binding),state=owners.get(g.seed),field=table.fields[j]!.value;
        if(field.kind!=="identifier"||!bind||bind.captured||bind.writes.length||bind.reads.length!==1||
           bind.reads[0]!.node!==field||!state?.captured||state.reads.length!==2||state.writes.length!==1||
           state.writes[0]!.node!==g.update.target||!state.reads.some(ref=>ref.node===g.update.target)||
           !state.reads.some(ref=>ref.node===g.cell))break;
        const [value,induction,create,ref,val,store,close]=ops.slice(cursor,cursor+7);
        const initialConst=value&&raw.constants[value.constantIndex??-1];
        const startValue=value?.opcode===Opcode.LOADN?value.d:
          (value?.opcode===Opcode.LOADK||value?.opcode===Opcode.LOADKX)&&initialConst?.kind==="number"?initialConst.value:undefined;
        if(!value||!induction||!create||!ref||!val||!store||!close||
           !Object.is(startValue,g.coefficient)||g.seed.definition!.register!==value.a||
           index.get(g.seed.definition!.pc)!==cursor||
           induction.opcode!==Opcode.LOADN||induction.d!==j+1||!Object.is(induction.d*(coef??g.coefficient),g.coefficient)||
           create.opcode!==Opcode.NEWCLOSURE||at(g.fn.creationSite!.pc)!==cursor+2||
           ref.capture?.type!==CaptureType.REF||ref.capture.source!==value.a||
           val.capture?.type!==CaptureType.VAL||val.capture.source!==induction.a||
           store.opcode!==Opcode.SETTABLEN||store.a!==create.a||store.b!==initial.a||store.c!==j||
           close.opcode!==Opcode.CLOSEUPVALS||close.a!==value.a||
           new Set([initial.a,value.a,induction.a,create.a]).size!==4||
           ops.slice(cursor,cursor+7).some(op=>targets.has(op.pc)||op.jumpTarget!==undefined))break;
        const line=lineAt(raw,create.pc), initLine=lineAt(raw,value.pc);
        if(!line||!initLine||initLine>=line||
           j>0&&(sourceLine!==line||stateLine!==initLine||protoD!==create.d||groups[0]!.reversed!==g.reversed))break;
        sourceLine=line;stateLine=initLine;protoD=create.d;coef??=g.coefficient;
        groups.push(g);cursor+=7;
      }
      if(groups.length!==n||coef===undefined||!Number.isFinite(coef)||Object.is(coef,-0))continue;
      if(gap){
        const op=ops[cursor],value=gap.values[0],origin=gap.definition;
        if(gap.names.length!==1||gap.values.length!==1||value?.kind!=="identifier"||
           value.name===name||gap.names[0]===name||!globals.has(value.name)||
           !origin||origin.prototypeId!==raw.id||index.get(origin.pc)!==cursor||
           op?.a!==origin.register||(op.opcode!==Opcode.GETIMPORT&&op.opcode!==Opcode.GETGLOBAL)||
           targets.has(op.pc)||op.uses.includes(initial.a))continue;
      }
      const first=groups[0]!, indexName=allocated.reserve("i");
      const fn=replaceReferences(first.fn,new Map([[first.index,ident(indexName)]]));
      const {creationSite:_moved,...recreated}=fn;
      const seed:Local={kind:"local",names:first.seed.names,values:[
        coef===1?ident(indexName):{kind:"binary",op:"*",left:ident(indexName),right:lit(coef)}
      ]};
      const set:Statement={kind:"assign",targets:[{kind:"index",table:ident(name),key:ident(indexName)}],values:[recreated]};
      const loop:Statement={kind:"numeric-for",name:indexName,start:lit(1),stop:lit(n),body:block([seed,set])};
      const fresh:Local={...s,values:[{kind:"table",fields:[]}]};
      statements.splice(begin,i-begin+1,fresh,loop,...(gap?[gap]:[]));
      i=begin+2;changes++;changed=true;
    }
    return changed?{...b,statements}:b;
  });
  return changes?{...ast,body}:ast;
}
