import {analyzeBindings} from "../analysis/Bindings.js";
import {ident, type Chunk, type FunctionDeclaration, type FunctionExpression, type Statement} from "../ast/Ast.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type Fn=FunctionDeclaration|FunctionExpression;
const plainTable=(op:DecodedInstruction|undefined)=>op?.opcode===Opcode.NEWTABLE&&op.b===0&&op.aux===0;
function created(p:Prototype,op:DecodedInstruction):number|undefined {
  if(op.opcode===Opcode.NEWCLOSURE)return p.childProtoIds[op.d];
  const k=op.opcode===Opcode.DUPCLOSURE?p.constants[op.d]:undefined;
  return k?.kind==="closure"?k.protoId:undefined;
}

/** Re-form an inlined private factory that allocates a fresh empty table,
 * then returns one closure over that table and the original function value.
 * The inlined and nested packets must allocate the exact same child
 * prototype and agree on both ordered VAL captures. */
export function restoreNativeTableClosureFactories(ast:Chunk,module:BytecodeModule):void {
  const root=module.prototypes[module.mainProtoId],body=ast.body;
  if(!root||root.instructions.length>4096||!root.childProtoIds.some(id=>{
    const p=module.prototypes[id];return !!p&&p.numParams===1&&!p.numUpvalues&&p.instructions.length===5&&plainTable(p.instructions[0]);
  }))return;
  const {bindings,globals}=analyzeBindings(body);
  if(["debug","getfenv","setfenv","_G"].some(name=>globals.has(name)))return;
  const stmts=body.statements, ops=root.instructions;
  const index=new Map(ops.map((op,at)=>[op.pc,at]));
  const targets=ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]);
  const site=(fn:Fn)=>fn.creationSite?.ownerProtoId===root.id?index.get(fn.creationSite.pc):undefined;
  for(const [fi,f] of stmts.entries()){
    if(f.kind!=="function-decl"||!f.local||f.params.length!==1||f.isVararg||f.body.statements.length!==2)continue;
    const si=site(f), op=si===undefined?undefined:ops[si];
    const underlying:number|undefined=op ? created(root,op) : undefined;
    const p:Prototype|undefined=underlying===undefined?undefined:module.prototypes[underlying];
    if(!p||p.numUpvalues||p.numParams!==1||p.instructions.length!==5||!plainTable(p.instructions[0]))continue;
    const [alloc,birth,cap0,cap1,end]:readonly DecodedInstruction[]=p.instructions;
    const factoryCell=alloc!.a;
    if(factoryCell===0||birth?.opcode!==Opcode.NEWCLOSURE||birth.a===factoryCell||
      end?.opcode!==Opcode.RETURN||end.a!==birth.a||end.b!==2||
      cap0?.capture?.type!==CaptureType.VAL||cap1?.capture?.type!==CaptureType.VAL)continue;
    const from=[cap0.capture.source,cap1.capture.source];
    if(from.indexOf(0)<0||from.indexOf(factoryCell)<0)continue;
    const child:number|undefined=p.childProtoIds[birth.d];
    if(child===undefined||module.prototypes[child]?.numUpvalues!==2)continue;
    const [initializer,ret]=f.body.statements;
    if(initializer?.kind!=="local"||initializer.names.length!==1||
       initializer.values.length!==1||initializer.values[0]?.kind!=="table"||initializer.values[0].fields.length||
       ret?.kind!=="return"||ret.values.length!==1||ret.values[0]?.kind!=="function-expr"||
       ret.values[0].creationSite?.ownerProtoId!==p.id||ret.values[0].creationSite?.pc!==birth.pc)continue;
    const nameBinding=bindings.filter(b=>b.scope===body&&b.name===f.name);
    if(nameBinding.length!==1||nameBinding[0]!.declaration!==f||nameBinding[0]!.reads.length||nameBinding[0]!.writes.length)continue;
    for(let i=fi+1;i+2<stmts.length;i++){
      const input=stmts[i], cell=stmts[i+1], result=stmts[i+2];
      if(input?.kind!=="local"||input.values.length!==1||input.names.length!==1||input.values[0]?.kind!=="function-expr"||
         cell?.kind!=="local"||cell.values.length!==1||cell.names.length!==1||cell.values[0]?.kind!=="table"||
         cell.values[0].fields.length||result?.kind!=="assign"||result.targets.length!==1||
         result.targets[0]?.kind!=="identifier"||result.values.length!==1||result.values[0]?.kind!=="function-expr")continue;
      const inputAt=site(input.values[0]), outAt=site(result.values[0]);
      if(inputAt===undefined||outAt===undefined)continue;
      const arg=ops[inputAt], out=ops[outAt], a=ops[outAt-1];
      const argChild=arg&&created(root,arg), farg=argChild===undefined?undefined:module.prototypes[argChild];
      const table=cell.values[0].nativeTableSite;
      if(!arg||!farg||!out||!a||out.opcode!==Opcode.NEWCLOSURE||created(root,out)!==child||!plainTable(a)||
         !table||table.ownerProtoId!==root.id||table.pc!==a.pc||table.register!==a.a||
         a.a===arg.a||out.a===arg.a||out.a===a.a||inputAt+1+farg.numUpvalues!==outAt-1||
         targets.some(pc=>pc>arg.pc&&pc<=(ops[outAt+2]?.pc??Infinity)))continue;
      const slots=[ops[outAt+1]?.capture,ops[outAt+2]?.capture];
      if(slots.some((v,k)=>v?.type!==CaptureType.VAL||v.source!==(from[k]===0?arg.a:a.a)))continue;
      const inputBinding=bindings.find(b=>b.declaration===input&&b.scope===body);
      const cache=bindings.find(b=>b.declaration===cell&&b.scope===body);
      const target=result.targets[0];
      if(!inputBinding||inputBinding.writes.length||!cache?.captured||cache.writes.length||
         !bindings.some(b=>b.scope===body&&b.writes.some(w=>w.node===target)))continue;
      const owned=new Set<object>();
      const visit=(node:unknown)=>{if(!node||typeof node!=="object"||owned.has(node))return;
        owned.add(node);for(const x of Object.values(node))visit(x);};
      visit(result.values[0].body);
      if(!cache.reads.length||!cache.reads.every(r=>owned.has(r.node)))continue;
      result.values=[{kind:"call",callee:ident(f.name),args:[ident(input.names[0]!)],open:false}];
      stmts.splice(i+1,1);
      return;
    }
  }
}
