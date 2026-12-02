import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type CompoundOperator,type Expression,type Statement} from "../ast/Ast.js";
import {forEachIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {numericStateBindings} from "./NumericState.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

const registerOperators=new Map<Opcode,CompoundOperator>([
  [Opcode.ADD,"+"],[Opcode.SUB,"-"],[Opcode.MUL,"*"],[Opcode.DIV,"/"],[Opcode.MOD,"%"],
]);
const operators=new Map<Opcode,CompoundOperator>([
  [Opcode.ADDK,"+"],[Opcode.SUBK,"-"],[Opcode.MULK,"*"],[Opcode.DIVK,"/"],[Opcode.MODK,"%"],
]);

function numberConstant(p:Prototype,index:number):number|undefined{
  const k=p.constants[index];
  return k?.kind==="number"?k.value:undefined;
}

/** Recover an existing zero-argument primitive update-and-return function
 * in the owner that natively expanded it. This restores numeric cell
 * identity, not a lookup or an approximation of the returned value. */
export function recoverNativeNumericSteps(ast:Chunk,module:BytecodeModule):Chunk{
  const normal=module.prototypes[module.mainProtoId],raw=normal&&normalizationSource(normal);
  if(!normal||!raw?.lineInfo||raw.instructions.length>20_000||raw.maxStackSize>100)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug"].some(g=>globals.has(g))||
     rewriteRegisterCount(bindings,ast.body)>120)return ast;
  const refs=new Map<object,LexicalBinding>(),ambiguous=new Set<object>();
  const declarations=new Map<Statement,LexicalBinding>(),nameCount=new Map<string,number>();
  for(const b of bindings){
    nameCount.set(b.name,(nameCount.get(b.name)??0)+1);
    if(b.declaration.kind==="function-decl"&&b.scope!==b.declaration.body)declarations.set(b.declaration,b);
    for(const {node} of [...b.reads,...b.writes]){
      if(refs.has(node)&&refs.get(node)!==b)ambiguous.add(node);
      refs.set(node,b);
    }
  }
  for(const o of ambiguous)refs.delete(o);
  let budget=35_000;
  const immutableNumeric=(e:Expression)=>{
    if(e.kind==="literal")return typeof e.value==="number";
    if(e.kind!=="identifier")return false;
    const b=refs.get(e),d=b?.declaration;
    if(!b||b.writes.length||!d)return false;
    if(d.kind==="numeric-for")return true;
    const init=d.kind==="local"?d.values[b.declarationIndex??-1]:undefined;
    return init?.kind==="literal"&&typeof init.value==="number";
  };
  const unreachableWrites=new Set<Statement>();
  for(const statement of ast.body.statements){
    if(statement.kind==="function-decl"&&statement.local&&!statement.isVararg&&statement.params.length===1){
      const b=declarations.get(statement),update=statement.body.statements[0];
      // An immutable, wholly unreferenced local function has no callable
      // path. Its abstract formal is not a possible writer until a proven
      // reconstructed call introduces a concrete numeric argument.
      if(b&&!b.reads.length&&!b.writes.length&&!b.captured&&update?.kind==="compound-assign"&&
         update.value.kind==="identifier"&&refs.get(update.value)?.declaration===statement)
        unreachableWrites.add(update);
    }
  }
  const numeric=numericStateBindings(bindings,refs,immutableNumeric,()=>--budget>0,unreachableWrites);
  if(!numeric.size)return ast;
  const ops=raw.instructions,indices=new Map(ops.map((op,i)=>[op.pc,i]));
  const mapped=new Map(normal.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const targets=new Set(ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
  type Helper={name:string;cell:LexicalBinding;register:number;op:CompoundOperator;n:number;updateLine:number;returnLine:number};
  function helper(s:Extract<Statement,{kind:"function-decl"}>):Helper|undefined{
    if(!s.local||s.params.length||s.isVararg||s.creationSite?.ownerProtoId!==raw!.id||
       s.body.statements.length!==2)return;
    const b=declarations.get(s),[change,result]=s.body.statements;
    if(!b||b.writes.length||b.captured||nameCount.get(s.name)!==1||
       change?.kind!=="compound-assign"||change.target.kind!=="identifier"||
       change.value.kind!=="literal"||typeof change.value.value!=="number"||
       result?.kind!=="return"||result.values.length!==1||result.values[0]!.kind!=="identifier")return;
    const cell=refs.get(change.target),d=cell?.declaration,home=d?.kind==="local"?d.definition:undefined;
    if(!cell||!numeric.has(cell)||refs.get(result.values[0]!)!==cell||
       !home||home.prototypeId!==raw!.id||d?.kind!=="local"||d.names.length!==1)return;
    const at=indices.get(mapped.get(s.creationSite.pc)??-1),creation=at===undefined?undefined:ops[at];
    if(!creation||at===undefined||creation.opcode!==Opcode.NEWCLOSURE)return;
    const cap=ops[at+1],child=module.prototypes[raw!.childProtoIds[creation.d]??-1];
    if(!child||child.numUpvalues!==1||cap?.opcode!==Opcode.CAPTURE||cap.capture?.source!==home.register||
       cap.capture.type!==CaptureType.REF||targets.has(cap.pc))return;
    const orig=normalizationSource(child),code=orig.instructions,[read,math,set,get,ret]=code;
    if(code.length!==5||!orig.lineInfo||read?.opcode!==Opcode.GETUPVAL||read.b!==0||
       !math||operators.get(math.opcode)!==change.op||math.b!==read.a||
       !Object.is(numberConstant(orig,math.c),change.value.value)||
       set?.opcode!==Opcode.SETUPVAL||set.a!==math.a||set.b!==0||get?.opcode!==Opcode.GETUPVAL||get.b!==0||
       ret?.opcode!==Opcode.RETURN||ret.b!==2||ret.a!==get.a)return;
    const updateLine=lineAt(orig,math.pc),returnLine=lineAt(orig,get.pc);
    if(!updateLine||!returnLine||updateLine===returnLine||lineAt(orig,ret.pc)!==returnLine)return;
    return {name:s.name,cell,register:home.register,op:change.op,n:change.value.value,updateLine,returnLine};
  }
  type SingleWrite={name:string;cell:LexicalBinding;register:number;op:CompoundOperator;line:number;pc:number;index:number};
  const rootStatements=new Map<Statement,number>();
  const resolvedTop:SingleWrite[]=[];
  for(const [rootIndex,root] of ast.body.statements.entries()){
    const descendants:unknown[]=[root];
    while(descendants.length){
      const x=descendants.pop();
      if(!x||typeof x!=="object")continue;
      if((x as Statement).kind==="compound-assign")rootStatements.set(x as Statement,rootIndex);
      for(const child of Object.values(x))if(child&&typeof child==="object")descendants.push(child);
    }
    if(root.kind!=="function-decl"||!root.local||root.params.length!==1||root.isVararg||
       root.creationSite?.ownerProtoId!==raw.id||nameCount.get(root.name)!==1)continue;
    const binding=declarations.get(root),[update,last]=root.body.statements;
    if(!binding||binding.captured||binding.writes.length||root.body.statements.length>2||
       last&&(last.kind!=="return"||last.values.length!==0)||update?.kind!=="compound-assign"||
       update.target.kind!=="identifier"||update.value.kind!=="identifier")continue;
    const argument=refs.get(update.value),cell=refs.get(update.target);
    const owner=cell?.declaration,def=owner?.kind==="local"?owner.definition:undefined;
    if(!argument||argument.declaration!==root||argument.scope!==root.body||argument.declarationIndex!==0||
       !cell||!numeric.has(cell)||def?.prototypeId!==raw.id)continue;
    const pc=mapped.get(root.creationSite.pc),at=pc===undefined?undefined:indices.get(pc),
      alloc=at===undefined?undefined:ops[at],cap=at===undefined?undefined:ops[at+1];
    if(pc===undefined||!alloc||alloc.opcode!==Opcode.NEWCLOSURE||cap?.opcode!==Opcode.CAPTURE||
       cap.capture?.type!==CaptureType.REF||cap.capture.source!==def.register||targets.has(cap.pc))continue;
    const child=module.prototypes[raw.childProtoIds[alloc.d]??-1];
    if(!child||child.numParams!==1||child.numUpvalues!==1||child.isVararg)continue;
    const p=normalizationSource(child),[read,math,store,ret]=p.instructions;
    if(!p.lineInfo||p.instructions.length!==4||read?.opcode!==Opcode.GETUPVAL||read.b!==0||!math||
       registerOperators.get(math.opcode)!==update.op||math.b!==read.a||math.c!==0||
       store?.opcode!==Opcode.SETUPVAL||store.b!==0||store.a!==math.a||ret?.opcode!==Opcode.RETURN||ret.b!==1)continue;
    const line=lineAt(p,math.pc);
    if(!line||lineAt(p,store.pc)!==line)continue;
    resolvedTop.push({name:root.name,cell,register:def.register,op:update.op,line,pc,index:rootIndex});
  }
  const body=rewriteBlocks(ast.body,b=>{
    const possible:Helper[]=[];
    let changed=false;
    const statements:Statement[]=[];
    for(let at=0;at<b.statements.length;at++){
      const s=b.statements[at]!;
      if(s.kind==="function-decl"){
        const h=helper(s);if(h)possible.push(h);
      }
      if(s.kind!=="compound-assign"||s.target.kind!=="identifier"||s.nativeWrite?.prototypeId!==raw.id){
        statements.push(s);continue;
      }
      const pc=s.nativeWrite.pc,i=indices.get(pc),math=i===undefined?undefined:ops[i];
      const slot=s.nativeWrite.register,location=rootStatements.get(s);
      if(math&&math.a===slot&&math.b===slot&&location!==undefined&&immutableNumeric(s.value)){
        const actual=registerOperators.get(math.opcode)===s.op&&math.c!==slot&&s.value.kind==="identifier"||
          operators.get(math.opcode)===s.op&&s.value.kind==="literal"&&Object.is(numberConstant(raw,math.c),s.value.value);
        const matches=actual?resolvedTop.filter(h=>h.pc<pc&&h.index<location&&h.register===slot&&h.op===s.op&&
          h.cell===refs.get(s.target)&&h.line===lineAt(raw,pc)):[];
        if(matches.length===1){
          statements.push({kind:"expression-stmt",expression:{kind:"call",callee:ident(matches[0]!.name),args:[s.value],open:false}});
          changed=true;continue;
        }
      }
      if(s.value.kind!=="literal"||typeof s.value.value!=="number"||
         !math||i===undefined||s.nativeWrite.register!==math.a||math.b!==math.a||operators.get(math.opcode)!==s.op||
         !Object.is(numberConstant(raw,math.c),s.value.value)){
        statements.push(s);continue;
      }
      const delta=s.value.value;
      const potential=possible.filter(h=>h.cell===refs.get(s.target)&&h.register===math.a&&h.op===s.op&&
        Object.is(h.n,delta)&&h.updateLine===lineAt(raw,pc));
      if(potential.length!==1){statements.push(s);continue;}
      const h=potential[0]!,next=ops[i+1];
      const expr:Expression={kind:"call",callee:ident(h.name),args:[],open:false};
      if(next&&lineAt(raw,next.pc)===h.returnLine){
        const snapshot=b.statements[at+1];
        if(next.opcode!==Opcode.MOVE||next.b!==h.register||targets.has(next.pc)){
          statements.push(s);continue;
        }
        if(snapshot?.kind==="local"&&snapshot.names.length===1&&snapshot.values.length===1&&
           snapshot.definition?.prototypeId===raw.id&&snapshot.definition.pc===next.pc&&
           snapshot.definition.register===next.a&&refs.get(snapshot.values[0]!)===h.cell){
          statements.push({...snapshot,values:[expr]});at++;changed=true;continue;
        }
        // A last requested value can still be in its original call slot
        // without a rendered MOVE declaration. Retain prior operand reads,
        // and never put a possibly changed cell into the old prefix.
        const c=snapshot?.kind==="expression-stmt"?snapshot.expression:undefined,sink=ops[i+2];
        if(c?.kind==="call"&&!c.open&&c.evaluation?.ownerProtoId===raw.id&&sink?.opcode===Opcode.CALL&&
           mapped.get(c.evaluation.pc)===sink.pc&&sink.b===c.args.length+1&&!targets.has(sink.pc)&&
           c.args.length>=2&&next.a===sink.a+c.args.length&&refs.get(c.args.at(-1)!)===h.cell&&
           c.callee.kind==="identifier"){
          const callee=refs.get(c.callee),getterPc=c.evaluation.operandPcs[0];
          const getter=ops[indices.get(getterPc===undefined?-1:mapped.get(getterPc)??-1)??-1];
          const symbol=getter&&raw.constants[getter.constantIndex??-1];
          // A private, unwritten callee or a witnessed ordinary print
          // lookup cannot observe this primitive write or acquire a FASTCALL.
          const stableCallee=callee ? !callee.writes.length : c.callee.name==="print"&&getter?.opcode===Opcode.GETIMPORT&&
            getter.pc<math.pc&&getter.a===sink.a&&symbol?.kind==="import"&&symbol.path.length===1&&symbol.path[0]==="print";
          const prefix=c.args.slice(0,-1);
          if(stableCallee&&prefix.every(arg=>{
            if(arg.kind==="literal")return true;
            const binding=arg.kind==="identifier"?refs.get(arg):undefined;
            return !!binding&&binding!==h.cell&&!binding.writes.length&&!binding.captured;
          })){
            let args=prefix;
            // The earlier operands can be private argument slots too,
            // including another reconstructed update-and-result packet.
            // Use their exact raw slot order, not an assumption that
            // moving reads across a state change is safe.
            const start=getter?.opcode===Opcode.GETIMPORT&&stableCallee?indices.get(getter.pc):undefined;
            const preamble=statements.slice(-prefix.length);
            if(start!==undefined&&i-start<=64&&preamble.length===prefix.length&&
               !ops.slice(start+1,i).some(op=>targets.has(op.pc)||op.jumpTarget!==undefined)){
              const slots:Expression[]=[],stagedNames=new Set<string>();
              let last=start,valid=true;
              for(const [argIndex,arg] of prefix.entries()){
                const binding=refs.get(arg),own=binding?.declaration,stage=preamble[argIndex]!;
                if(arg.kind!=="identifier"||!binding||binding.scope!==b||binding.reads.length!==1||
                   own?.kind!=="local"||stage.kind!=="local"||stage.names.length!==1||stage.names[0]!==arg.name||
                   stage.values.length!==1||!stage.definition||stage.definition!==own.definition&&
                    stage.definition.pc!==own.definition?.pc||
                   stage.definition.prototypeId!==raw.id||stage.definition.debugName||stage.debugDeclaration||
                   stage.definition.register!==sink.a+argIndex+1){valid=false;break;}
                const k=indices.get(stage.definition.pc),v=stage.values[0]!;
                if(k===undefined||k<=last||k>=i||!ops[k]!.defs.includes(stage.definition.register)||
                   (v.kind==="call" && !(v.callee.kind==="identifier"&&possible.some(h=>h.name===(v.callee as {name:string}).name)))||
                   !["identifier","literal","binary","unary","call"].includes(v.kind)){
                  valid=false;break;
                }
                stagedNames.add(arg.name);last=k;slots.push(v);
              }
              if(valid){
                for(const value of slots)forEachIdentifier(value,name=>{if(stagedNames.has(name))valid=false;});
                if(valid){args=slots;statements.length-=preamble.length;}
              }
            }
            statements.push({kind:"expression-stmt",expression:{...c,args:[...args,expr]}});
            at++;changed=true;continue;
          }
        }
        statements.push(s);continue;
      }
      // The native result was not requested. Use a statement call, not
      // a made-up temporary or a later approximation of the cell.
      statements.push({kind:"expression-stmt",expression:expr});changed=true;
    }
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
