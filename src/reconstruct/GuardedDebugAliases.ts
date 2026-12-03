import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,ident,type Chunk,type Expression} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

function equalString(e:Expression){
  return e.kind==="binary"&&e.op==="=="&&e.right.kind==="literal"&&typeof e.right.value==="string"?
    {subject:e.left,test:e.right.value}:undefined;
}

/** Optimized bytecode can retain the inner debug slot while coalescing its
 * alias with the incoming formal. Keep the real lexical shadow within the
 * guarded region. Do not invent the type cast that may have been erased. */
export function recoverGuardedDebugAliases(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const prior=owners.get(node);
    owners.set(node,prior===undefined||prior===b?b:null);
  }
  let budget=64;
  const body=rewriteBlocks(ast.body,scope=>{
    if(budget<=0)return scope;
    const statements=scope.statements.slice();
    let changed=false;
    for(let i=0;i+1<statements.length&&budget>0;i++){
      const guard=statements[i],failure=statements[i+1];
      if(guard?.kind!=="if"||guard.branches.length||guard.alternate||guard.consequent.statements.length!==1||
        guard.test.kind!=="binary"||guard.test.op!=="and"||failure?.kind!=="return"||failure.values.length!==1)continue;
      const left=equalString(guard.test.left),right=equalString(guard.test.right),success=guard.consequent.statements[0];
      if(left?.subject.kind!=="identifier"||right?.subject.kind!=="call"||right.subject.open||right.subject.args.length!==1||
        right.subject.callee.kind!=="identifier"||!["type","typeof"].includes(right.subject.callee.name)||
        owners.has(right.subject.callee)||globalWrites.has(right.subject.callee.name)||
        success?.kind!=="return"||success.values.length!==1)continue;
      const call=right.subject,read=call.args[0],returned=success.values[0];
      if(read?.kind!=="property"||returned?.kind!=="property"||read.name!==returned.name||
        read.object.kind!=="identifier"||returned.object.kind!=="identifier")continue;
      const formal=owners.get(read.object),test=owners.get(left.subject),decl=test?.declaration,func=formal?.declaration;
      if(!formal||formal!==owners.get(returned.object)||formal.captured||formal.writes.length||
        formal.declarationIndex===undefined||(func?.kind!=="function-decl"&&func?.kind!=="function-expr")||
        formal.scope!==scope||decl?.kind!=="local"||!decl.definition||test?.writes.length)continue;
      const definition=decl.definition,site=call.evaluation,yes=success.nativeReturn,no=failure.nativeReturn; const testName=left.subject.name;
      if(!site||yes?.prototypeId!==site.ownerProtoId||no?.prototypeId!==site.ownerProtoId||definition.prototypeId!==site.ownerProtoId)continue;
      budget--;
      const p=raw.prototypes[site.ownerProtoId],normal=module.prototypes[site.ownerProtoId];
      if(!p?.lineInfo||!normal)continue;
      const mapped=normal.instructions.find(x=>x.pc===site.pc),rawCall=mapped?.originalPc??mapped?.pc;
      const at=p.instructions.findIndex(x=>x.pc===rawCall),firstReturn=p.instructions.findIndex(x=>x.pc===yes.pc);
      const check=p.instructions[at+1],getResult=p.instructions[firstReturn-1],nativeCall=p.instructions[at];
      const exit=p.instructions[firstReturn+1],ret=p.instructions[firstReturn];
      const source=returned.object.name;
      const origins=p.locals.filter(l=>l.name===source&&l.startPc===0&&l.register<p.numParams&&l.endPc>no.pc);
      if(origins.length!==1||source!==formal.name)continue;
      const reg=origins[0]!.register;
      if(reg!==formal.declarationIndex+(func.kind==="function-decl"&&func.name.includes(":")?1:0))continue;
      const aliases=p.locals.filter(l=>l.name===source&&l.register===reg&&l.startPc>0&&l.endPc===no.pc);
      if(aliases.length!==1)continue;
      const start=p.instructions.findIndex(x=>x.pc===aliases[0]!.startPc),outer=p.instructions[start-1],getArg=p.instructions[start];
      const headLine=outer&&lineAt(p,outer.pc),callLine=check&&lineAt(p,check.pc);
      const stringAt=(i:typeof p.instructions[number])=>i.constantIndex===undefined?undefined:p.constants[i.constantIndex];
      const match=(i:typeof p.instructions[number]|undefined,text:string,slot:number)=>{
        if(i?.opcode!==Opcode.JUMPXEQKS||i.a!==slot||i.jumpTarget!==no.pc||((i.aux??0)>>>31)!==1)return false;
        const c=stringAt(i);return c?.kind==="string"&&c.value===text;
      };
      const prop=(i:typeof p.instructions[number]|undefined,name:string,slot:number)=>{
        if(i?.opcode!==Opcode.GETTABLEKS||i.b!==reg||i.a!==slot)return false;
        const c=stringAt(i);return c?.kind==="string"&&c.value===name;
      };
      if(start<1||at<start||firstReturn!==at+3||ret?.opcode!==Opcode.RETURN||ret.b!==2||exit?.pc!==no.pc||
        headLine===undefined||callLine===undefined||headLine>=callLine||!outer||
        !p.locals.some(l=>l.register===definition.register&&l.name===testName&&l.startPc<=outer.pc&&l.endPc>outer.pc)||
        nativeCall?.opcode!==Opcode.CALL||
        nativeCall.b!==2||nativeCall.c!==2||!match(outer,left.test,definition.register)||!match(check,right.test,nativeCall.a)||
        !prop(getArg,read.name,nativeCall.a+1)||!prop(getResult,read.name,ret.a)||
        p.instructions.slice(start,firstReturn).some(x=>x.defs.includes(reg)||x.capture||
          x.jumpTarget!==undefined&&x!==check&&!(isFastCall(x.opcode)&&x.jumpTarget===check!.pc)))continue;
      // The incoming formal and inner local really share this VM slot. Make
      // the source declaration visible again, nested outside the second test.
      statements[i]={...guard,test:guard.test.left,consequent:block([
        {kind:"local",names:[source],values:[ident(source)]},
        {...guard,test:guard.test.right},
      ])};
      changed=true;
    }
    return changed?{...scope,statements}:scope;
  });
  return body===ast.body?ast:{...ast,body};
}
