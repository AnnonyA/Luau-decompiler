import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

const plain=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
const field=(e:Expression)=>e.kind==="property"?{base:e.object,name:e.name}:
  e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string"?{base:e.table,name:e.key.value}:undefined;

/** Some named scalar exports become return (call) after debug stripping.
 * A distinct native call statement before the return, one fixed result, and
 * a literal factory label or a relative module name are sufficient to
 * restore a descriptive local without introducing a second evaluation. */
export function recoverNamedScalarExport(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const list=ast.body.statements, finish=list.at(-1);
  if(finish?.kind!=="return"||finish.values.length!==1||finish.values[0]?.kind!=="paren"||
    finish.nativeReturn?.prototypeId!==raw.mainProtoId)return ast;
  const call=plain(finish.values[0]), ret=finish.nativeReturn;
  if(call.kind!=="call"||call.open||(call.args.length!==1&&call.args.length!==2)||call.evaluation?.ownerProtoId!==ret.prototypeId)return ast;
  const rp=raw.prototypes[ret.prototypeId],np=module.prototypes[ret.prototypeId];
  if(!rp?.lineInfo||!np)return ast;
  const native=(pc:number)=>{
    const i=np.instructions.find(x=>x.pc===pc);
    return i&&rp.instructions.find(y=>y.pc===(i.originalPc??i.pc));
  };
  const leave=native(ret.pc),invoke=native(call.evaluation.pc);
  if(leave?.opcode!==Opcode.RETURN||leave.b!==2||leave.a!==ret.register||
    !invoke||invoke.opcode!==Opcode.CALL&&invoke.opcode!==Opcode.CALLFB||
    invoke.c!==2||invoke.b!==call.args.length+1||invoke.a!==leave.a||invoke.pc+invoke.width!==leave.pc||
    rp.instructions.at(-1)!==leave||
    rp.instructions.some(i=>i.jumpTarget===leave.pc||i.jumpTarget===invoke.pc))return ast;
  const line=lineAt(rp,invoke.pc),last=lineAt(rp,leave.pc);
  if(line===undefined||last===undefined||last<=line||
    rp.locals.some(l=>l.register===leave.a&&l.startPc<=leave.pc&&l.endPc>leave.pc))return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("require")||globalWrites.has("script")||
    ["getfenv","setfenv","_G"].some(x=>globals.has(x)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of b.reads){
    const old=owners.get(node);owners.set(node,old===undefined||old===b?b:null);
  }
  const relative=(expr:Expression)=>{
    const path:string[]=[];
    let x=plain(expr), usedAlias=false;
    for(let fuel=14;fuel>0;fuel--){
      const next=field(x);
      if(next){path.push(next.name);x=plain(next.base);continue;}
      if(x.kind!=="identifier")return;
      const b=owners.get(x);
      if(!b&&!owners.has(x)&&x.name==="script"&&path.at(-1)==="Parent"&&path.length>=2&&path[0]!=="Parent")return path[0];
      if(usedAlias||!b||b.scope!==ast.body||b.writes.length||b.declaration.kind!=="local"||
        b.declaration.names.length!==1||b.declaration.values.length!==1)return;
      usedAlias=true;
      x=plain(b.declaration.values[0]!);
    }
  };
  const requireCall=(e:Expression)=>{
    if(e.kind!=="call"||e.open||e.args.length!==1||e.callee.kind!=="identifier"||
      e.callee.name!=="require"||owners.has(e.callee))return;
    return relative(e.args[0]!);
  };
  let label=requireCall(call);
  if(!label&&call.args.length===2){
    // Diagnostic names accepted by the relative strict-record module are
    // properties of the table being exported, not of an arbitrary callee.
    const strict=owners.get(call.callee),decl=strict?.declaration,input=plain(call.args[0]!),
      text=plain(call.args[1]!);
    const args=call.evaluation.operandPcs, load=args[2]===undefined?undefined:native(args[2]);
    const constant=load?.constantIndex===undefined?undefined:rp.constants[load.constantIndex];
    if(!strict||strict.scope!==ast.body||strict.writes.length||
      decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1||
      requireCall(plain(decl.values[0]!))!=="strict"||
      input.kind!=="table"||input.nativeTableSite?.ownerProtoId!==ret.prototypeId||!input.fields.length||
      text.kind!=="literal"||typeof text.value!=="string"||!/^[A-Z][A-Za-z0-9_]{0,63}$/.test(text.value)||
      load?.opcode!==Opcode.LOADK&&load?.opcode!==Opcode.LOADKX||load.a!==invoke.a+2||
      constant?.kind!=="string"||constant.value!==text.value)return ast;
    label=text.value;
  }
  if(!label){
    const named=field(plain(call.callee)),text=call.args[0]!;
    const b=named&&owners.get(named.base), d=b?.declaration;
    if(named?.name!=="named"||!b||b.scope!==ast.body||b.writes.length||
      d?.kind!=="local"||d.names.length!==1||d.values.length!==1||requireCall(plain(d.values[0]!))!=="Symbol"||
      text.kind!=="literal"||typeof text.value!=="string"||!/^[A-Z][A-Za-z0-9_]{0,63}$/.test(text.value))return ast;
    label=text.value;
  }
  if(!isValidIdentifier(label)||globals.has(label)||bindings.some(b=>b.name===label)||
    !/^[A-Za-z_]\w{0,63}$/.test(label))return ast;
  return {...ast,body:{...ast.body,statements:[
    ...list.slice(0,-1),{kind:"local",names:[label],values:[call]},{...finish,values:[ident(label)]},
  ]}};
}
