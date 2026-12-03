import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Block,Chunk,Expression,FunctionDeclaration,FunctionExpression,Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Fn=FunctionDeclaration|FunctionExpression;
const bare=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
const contract=/^`([A-Za-z_][A-Za-z0-9_]{0,47})` must be (?:a |an )?(string|number|boolean|table|function|userdata)( or nil)?[.!]?$/;
const required=/^`([A-Za-z_][A-Za-z0-9_]{0,47})` is required[.!]?$/;
const prose=/^(?:[A-Z][a-zA-Z]*(?: [A-Za-z][A-Za-z0-9_]*){0,4} )?([a-z][A-Za-z0-9_]{0,47}) must be (?:a |an )?(string|number|boolean|table|function|userdata)[.!]?$/;
const lookupNameContract=/^([A-Z][a-zA-Z0-9]{2,28})Name must be a string; got %\*$/;
const nameContract=/^[A-Z][A-Za-z0-9_]*(?: [A-Za-z][A-Za-z0-9_]*){0,4} must be created using (?:a |an )(string|number|boolean) ([a-z][A-Za-z0-9_]{0,47})[.!]?$/;

/** A retained declaration contract can name a stripped formal. Match the
 * same binding in each arm of an optional check. Preserve genuine native
 * names, and never rename an argument mentioned only in diagnostic prose. */
export function recoverDeclaredContractFormalNames(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule,nativeNames:ReadonlySet<string>):Chunk{
  const functions=new Set<Fn>(),types=new Set<string>(),pending:unknown[]=[ast.body];
  let hasContract=false,fuel=105000;
  while(pending.length){
    if(fuel--<=0)return ast;
    const x=pending.pop();if(!x||typeof x!=="object")continue;
    const n=x as Expression|Statement;
    if((n.kind==="function-decl"||n.kind==="function-expr")&&n.params.length&&n.creationSite)functions.add(n);
    if(n.kind==="literal"&&typeof n.value==="string"&&
      (contract.test(n.value)||required.test(n.value)||prose.test(n.value)||nameContract.test(n.value)||lookupNameContract.test(n.value)))hasContract=true;
    for(const [k,v] of Object.entries(x)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else pending.push(v);
    }
  }
  if(!hasContract)return ast;
  const originals=analyzeBindings(ast.body);
  if(["assert","type","typeof"].some(n=>originals.globalWrites.has(n))||
    ["getfenv","setfenv","_G"].some(n=>originals.globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of originals.bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===b?b:null);
  }
  const global=(value:Expression,n:string):boolean=>{
    const e=bare(value);return e.kind==="identifier"&&e.name===n&&!owners.has(e);
  };
  const subjects=new Map<LexicalBinding,{label:string,fn:Fn}|null>();
  for(const fn of functions){
    if(fn.kind==="function-decl"&&fn.name.includes(":"))continue;
    const s=fn.creationSite!;
    const i=normal.prototypes[s.ownerProtoId]?.instructions.find(x=>x.pc===s.pc),outer=raw.prototypes[s.ownerProtoId];
    const x=i&&outer?.instructions.find(i2=>i2.pc===(i.originalPc??i.pc));
    const k=x?.opcode===Opcode.DUPCLOSURE?outer?.constants[x.d]:undefined;
    const id=k?.kind==="closure"?k.protoId:x?.opcode===Opcode.NEWCLOSURE?outer?.childProtoIds[x.d]:undefined;
    const p=id===undefined?undefined:raw.prototypes[id];
    if(!p||p.numParams!==fn.params.length||p.isVararg!==fn.isVararg)continue;
    const start=p.instructions[0],entry=start?.opcode===Opcode.PREPVARARGS?start.pc+start.width:0;
    const asNil=(e:Expression,op:"=="|"~="):LexicalBinding|undefined=>{
      const t=bare(e);if(t.kind!=="binary"||t.op!==op)return;
      const [l,r]=[bare(t.left),bare(t.right)];const nil=l.kind==="literal"?l:r;
      return nil.kind==="literal"&&nil.value===null?(owners.get(nil===l?r:l)??undefined):undefined;
    };
    const asType=(e:Expression,tag:string):LexicalBinding|undefined=>{
      const t=bare(e);if(t.kind!=="binary"||t.op!=="==")return;
      const [l,r]=[bare(t.left),bare(t.right)],c=l.kind==="call"?l:r,lit=c===l?r:l;
      if(lit.kind!=="literal"||lit.value!==tag||c.kind!=="call"||c.open||c.args.length!==1||
        c.evaluation?.ownerProtoId!==p.id||(!global(c.callee,"type")&&!global(c.callee,"typeof")))return;
      return owners.get(bare(c.args[0]!))??undefined;
    };
    const scan=(block:Block,depth:number)=>{
      if(depth>8)return;
      block.statements.forEach((stmt,k)=>{
        if(stmt.kind==="if"){
          scan(stmt.consequent,depth+1);
          for(const b of stmt.branches)scan(b.body,depth+1);
          if(stmt.alternate)scan(stmt.alternate,depth+1);
          return;
        }
        if(stmt.kind==="do"){scan(stmt.body,depth+1);return;}
        if(stmt.kind!=="expression-stmt")return;
        const call=bare(stmt.expression);
        if(call.kind!=="call"||call.open||call.args.length!==2||call.evaluation?.ownerProtoId!==p.id||
          !global(call.callee,"assert"))return;
        const message=bare(call.args[1]!);
        const rendered=message.kind==="method-call"&&message.name==="format"&&message.args.length===1&&
          message.evaluation?.ownerProtoId===p.id&&bare(message.object).kind==="literal"
          ? bare(message.object) : message;
        if(rendered.kind!=="literal"||typeof rendered.value!=="string")return;
        const wording=rendered.value;
        let subject=bare(call.args[0]!);
        if(subject.kind==="identifier"){
          const temp=owners.get(subject),prev=block.statements[k-1];
          if(!temp||!prev||temp.scope!==block)return;
          if(prev===temp.declaration&&prev.kind==="local"&&prev.values.length===1&&prev.names.length===1){
            subject=bare(prev.values[0]!);
          }else if(prev.kind==="assign"&&prev.targets.length===1&&prev.values.length===1&&owners.get(prev.targets[0]!)===temp){
            subject=bare(prev.values[0]!);
          }else return;
        }
        const lookup=message.kind==="method-call"?lookupNameContract.exec(wording):null;
        const requirement=message.kind==="literal"?required.exec(wording):null;
        const typed=message.kind==="literal"?contract.exec(wording):null;
        const plain=message.kind==="literal"?prose.exec(wording):null;
        const named=message.kind==="literal"?nameContract.exec(wording):null;
        const suffix=lookup?.[1];
        const label=requirement?.[1]??typed?.[1]??plain?.[1]??named?.[2]??
          (suffix?suffix[0]!.toLowerCase()+suffix.slice(1)+"Name":undefined);
        if(!label||!isValidIdentifier(label)||types.has(label)||originals.globals.has(label))return;
        let param:LexicalBinding|undefined;
        if(lookup&&suffix&&message.kind==="method-call"){
          // A styled diagnostic label is not enough. Link it to the
          // actual named getter, the reported type and an earlier key read.
          const method="Get"+suffix;
          if(fn.kind!=="function-decl"||fn.local||!fn.name.endsWith("."+method)||
            p.debugName!==method||p.numParams!==1||fn.isVararg||block!==fn.body) return;
          const inspect=bare(message.args[0]!);
          param=asType(subject,"string");
          if(!param||inspect.kind!=="call"||inspect.open||inspect.args.length!==1||
            inspect.evaluation?.ownerProtoId!==p.id||(!global(inspect.callee,"type")&&!global(inspect.callee,"typeof"))||
            owners.get(bare(inspect.args[0]!))!==param)return;
          const present=block.statements.slice(0,k).some(s=>{
            if(s.kind!=="local"||s.names.length!==1||s.values.length!==1)return false;
            const value=bare(s.values[0]!);
            if(value.kind!=="index"||owners.get(bare(value.key))!==param)return false;
            const captured=owners.get(bare(value.table));
            return !!captured&&captured.scope!==fn.body&&captured.declaration.kind==="local";
          });
          if(!present)return;
        }else if(requirement)param=asNil(subject,"~=");
        else if(typed?.[3]){
          if(subject.kind!=="binary"||subject.op!=="or")return;
          const a=asType(subject.left,typed[2]!),b=asType(subject.right,typed[2]!);
          if(a&&asNil(subject.right,"==")===a)param=a;
          if(b&&asNil(subject.left,"==")===b)param=b;
        }else param=asType(subject,(typed?.[2]??plain?.[2]??named?.[1])!);
        if(!param||param.declaration!==fn||param.scope!==fn.body||param.declarationIndex===undefined||param.writes.length||
          param.name===label||nativeNames.has(param.name)||types.has(param.name)||originals.globals.has(param.name)||
          param.reads.some(r=>r.declarationRoot||owners.get(r.node)!==param)||
          p.locals.some(l=>l.register===param!.declarationIndex&&l.startPc===entry&&l.endPc>entry&&l.name!==label))return;
        // Prose may describe a donor even when a checked table is instead
        // populated from a different formal. A bare message is not proof
        // of the destination's original spelling in a cross-formal copy.
        if(plain?.[2]==="table"&&fn.body.statements.some(loop=>{
          if(loop.kind!=="generic-for"||loop.iterators.length!==1)return false;
          const iter=bare(loop.iterators[0]!);
          if(iter.kind!=="call"||iter.open||iter.args.length!==1||
            !["pairs","ipairs"].some(n=>global(iter.callee,n)))return false;
          const source=owners.get(bare(iter.args[0]!));
          if(!source||source===param||source.declaration!==fn||source.declarationIndex===undefined)return false;
          const copies=(block:Block,depth=0):boolean=>depth<4&&block.statements.some(st=>{
            if(st.kind==="assign")return st.targets.some(t=>t.kind==="index"&&owners.get(bare(t.table))===param);
            if(st.kind==="if")return copies(st.consequent,depth+1)||st.branches.some(b=>copies(b.body,depth+1))||
              !!st.alternate&&copies(st.alternate,depth+1);
            return st.kind==="do"&&copies(st.body,depth+1);
          });
          return copies(loop.body);
        }))return;
        const old=subjects.get(param);
        subjects.set(param,old===undefined||old?.label===label?{label,fn}:null);
      });
    };
    scan(fn.body,0);
  }
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  let attempts=24;
  for(const [b,w] of subjects){
    if(!w||attempts--<=0)continue;
    const rename=(text:string)=>{w.fn.params[b.declarationIndex!]=text;for(const r of b.reads)r.node.name=text;};
    rename(w.label);
    const after=analyzeBindings(ast.body);
    if(after.globals.size!==originals.globals.size||[...originals.globals].some(n=>!after.globals.has(n))||
      after.bindings.length!==originals.bindings.length||originals.bindings.some((a,i)=>{
        const n=after.bindings[i]!;
        return a.declaration!==n.declaration||a.declarationIndex!==n.declarationIndex||a.scope!==n.scope||a.captured!==n.captured||
          a.reads.length!==n.reads.length||a.writes.length!==n.writes.length||
          a.reads.some((r,j)=>key(r)!==key(n.reads[j]!))||a.writes.some((r,j)=>key(r)!==key(n.writes[j]!));
      }))rename(b.name);
  }
  return ast;
}
