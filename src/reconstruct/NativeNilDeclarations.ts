import {analyzeBindings} from "../analysis/Bindings.js";
import {lit,type Chunk,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Retain a native leading nil-value local removed by dead-store cleanup.
 * The name, initialized value and opening point come from the bytecode;
 * the original choice of explicit nil versus implicit initialization does not. */
export function recoverNativeNilDeclarations(ast:Chunk,raw:BytecodeModule):Chunk {
  const p=raw.prototypes[raw.mainProtoId];
  if(!p?.lineInfo||!p.locals.length||p.numParams)return ast;
  const first=p.instructions[0]?.opcode===Opcode.PREPVARARGS?1:0;
  if(p.instructions[first]?.opcode!==Opcode.LOADNIL)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(bindings.filter(b=>b.depth===0).length>128||p.maxStackSize>120||
    ["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  // A nested binding still shadows this dead module-level cell. Only an
  // existing declaration in the same block or a free read/write could
  // resolve differently when the module opening is restored.
  const occupied=new Set([...globals,...bindings.filter(b=>b.scope===ast.body).map(b=>b.name)]);
  const stack:unknown[]=[ast.body];
  let fuel=100_000;
  while(stack.length){
    if(fuel--===0)return ast;
    const node=stack.pop();
    if(!node||typeof node!=="object")continue;
    for(const [key,value] of Object.entries(node)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(key)){
        for(const text of Array.isArray(value)?value:[value])if(typeof text==="string")
          for(const id of text.match(/[A-Za-z_]\w*/g)??[])occupied.add(id);
      }else stack.push(value);
    }
  }
  const prefix:Statement[]=[];
  for(let i=first;i<first+6;i++){
    const init=p.instructions[i];
    if(init?.opcode!==Opcode.LOADNIL)break;
    const start=init.pc+init.width;
    const ranges=p.locals.filter(l=>l.register===init.a&&l.startPc===start&&l.endPc>start);
    if(ranges.length!==1)break;
    const range=ranges[0]!,name=range.name;
    if(!isValidIdentifier(name)||occupied.has(name)||lineAt(p,init.pc)===undefined||
      p.locals.some(l=>l!==range&&l.register===init.a&&l.startPc<range.endPc&&l.endPc>range.startPc))break;
    let observed=false;
    for(let n=i+1;n<p.instructions.length;n++){
      const subsequent=p.instructions[n]!;
      if(subsequent.uses.includes(init.a)||
        subsequent.capture?.type!==CaptureType.UPVAL&&subsequent.capture?.source===init.a){
        observed=true;break;
      }
      if(subsequent.defs.includes(init.a)||subsequent.pc>=range.endPc)break;
    }
    if(observed||p.instructions.some(x=>x.jumpTarget===init.pc))break;
    occupied.add(name);
    prefix.push({kind:"local",names:[name],values:[lit(null)],debugDeclaration:{
      prototypeId:p.id,startPc:range.startPc,endPc:range.endPc,register:range.register,
    }});
  }
  return prefix.length?{...ast,body:{...ast.body,statements:[...prefix,...ast.body.statements]}}:ast;
}
