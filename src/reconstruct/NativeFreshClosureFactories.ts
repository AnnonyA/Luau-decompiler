import {analyzeBindings} from "../analysis/Bindings.js";
import type {Block,Chunk,FunctionDeclaration,FunctionExpression,LocalDeclaration} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";

type Fn=FunctionDeclaration|FunctionExpression;

/** Reuse an already-native, private factory when a single sibling NEWCLOSURE
 * has the same prototype and an otherwise unobservable fresh literal cell.
 * A reused function value is not a reused closure object. */
export function reuseFreshClosureFactories(ast:Chunk,module:BytecodeModule):void {
  function site(fn:Fn) {
    const origin=fn.creationSite;
    const owner=origin && module.prototypes[origin.ownerProtoId];
    const at=owner?.instructions.findIndex(i=>i.pc===origin?.pc)??-1;
    if(!owner || at<0)return;
    const op=owner.instructions[at]!;
    let child:number|undefined;
    if(op.opcode===Opcode.NEWCLOSURE) child=owner.childProtoIds[op.d];
    else if(op.opcode===Opcode.DUPCLOSURE) {
      const k=owner.constants[op.d];
      if(k?.kind==="closure")child=k.protoId;
    }
    return child===undefined?undefined:{child,op,cap:owner.instructions[at+1],owner};
  }
  function literal(local:LocalDeclaration) {
    const v=local.values[0];
    return local.names.length===1 && local.values.length===1 && v?.kind==="literal" &&
      (typeof v.value==="number" || typeof v.value==="boolean" || typeof v.value==="string" || v.value===null)
      ? v : undefined;
  }
  function descendants(root:Block):Set<object> {
    const seen=new Set<object>();
    function visit(v:unknown) {
      if(!v || typeof v!=="object" || seen.has(v))return;
      seen.add(v);for(const c of Object.values(v))visit(c);
    }
    visit(root);return seen;
  }
  function refAtom(cap:DecodedInstruction|undefined):number|undefined {
    return cap?.capture?.type===CaptureType.REF ? cap.capture.source:undefined;
  }
  const owners=new Map<number,number>();
  let nativeSiblings=false;
  for(const owner of module.prototypes) {
    for(const op of owner.instructions) {
      if(op.opcode!==Opcode.NEWCLOSURE)continue;
      const child=owner.childProtoIds[op.d];
      if(child===undefined || module.prototypes[child]?.numUpvalues!==1)continue;
      const before=owners.get(child);
      if(before!==undefined && before!==owner.id)nativeSiblings=true;
      owners.set(child,owner.id);
    }
  }
  if(!nativeSiblings)return;
  const {bindings,globals}=analyzeBindings(ast.body);
  // Environments or stack inspection can distinguish an extra source call.
  if(["getfenv","setfenv","debug"].some(n=>globals.has(n)))return;
  const statements=ast.body.statements;
  for(let i=1;i<statements.length;i++){
    const local=statements[i-1], create=statements[i];
    if(local?.kind!=="local" || create?.kind!=="local" || create.names.length!==1 ||
       create.values.length!==1 || create.values[0]?.kind!=="function-expr")continue;
    const value=literal(local), inner=create.values[0], original=site(inner);
    if(!value || !original || original.op.opcode!==Opcode.NEWCLOSURE ||
       module.prototypes[original.child]?.numUpvalues!==1 || refAtom(original.cap)===undefined)continue;
    const cells=bindings.filter(b=>b.declaration===local);
    if(cells.length!==1 || !cells[0]!.captured)continue;
    const uses=descendants(inner.body);
    if(![...cells[0]!.reads,...cells[0]!.writes].every(r=>uses.has(r.node)))continue;
    const candidate=statements.slice(0,i-1).filter((f):f is FunctionDeclaration=>
      f.kind==="function-decl" && f.local && !f.params.length && !f.isVararg &&
      f.body.statements.length===2);
    const factories=candidate.filter(f=>{
      const [seed,ret]=f.body.statements;
      if(seed?.kind!=="local" || ret?.kind!=="return" || ret.values.length!==1 ||
         ret.values[0]?.kind!=="function-expr" || !Object.is(literal(seed)?.value,value.value))return false;
      const make=site(f), nested=site(ret.values[0]);
      if(!make || !nested || module.prototypes[make.child]?.numUpvalues!==0 ||
         nested.owner.id!==make.child || nested.child!==original.child ||
         nested.op.opcode!==Opcode.NEWCLOSURE || refAtom(nested.cap)===undefined) return false;
      const bind=bindings.filter(b=>b.declaration===f && b.declarationIndex===undefined);
      if(bind.length!==1 || bind[0]!.reads.length || bind[0]!.writes.length ||
         bindings.filter(b=>b.scope===ast.body && b.name===f.name).length!==1)return false;
      const owned=bindings.filter(b=>b.declaration===seed);
      if(owned.length!==1 || !owned[0]!.captured)return false;
      const nodes=descendants(ret.values[0].body);
      return [...owned[0]!.reads,...owned[0]!.writes].every(r=>nodes.has(r.node));
    });
    if(factories.length!==1)continue;
    const name=factories[0]!.name;
    create.values=[{kind:"call",callee:{kind:"identifier",name},args:[],open:false,inlineForIdentity:true}];
    statements.splice(i-1,1);
    i--;
  }
}
