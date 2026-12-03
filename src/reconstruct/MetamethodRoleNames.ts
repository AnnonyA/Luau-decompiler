import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,FunctionDeclaration,FunctionExpression,Statement,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Fn=FunctionDeclaration|FunctionExpression;
type Node=Expression|Statement;
const bare=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
const roleKeys=new Set(["__tostring"]);
const fieldName=(f:TableField)=>f.name??(f.key?.kind==="literal"?f.key.value:undefined);

/** Recover conventionally named receiver/key roles only for closures
 * actually installed as __tostring by setmetatable, and only when its
 * first formal is used as a receiver. A similarly named ordinary field
 * supplies no evidence. Valid native lexical labels win. */
export function recoverMetamethodRoleNames(ast:Chunk,nativeNames:ReadonlySet<string>,normal:BytecodeModule,raw:BytecodeModule):Chunk{
  const types=new Set<string>(),calls:Extract<Expression,{kind:"call"}>[]=[];
  const parents=new Map<object,Node|null>(),pending:[unknown,Node?][]=[[ast.body]];
  let fuel=110_000,hasSetmetatable=false;
  while(pending.length){
    if(fuel--<=0)return ast;
    const [x,parent]=pending.pop()!;
    if(!x||typeof x!=="object")continue;
    const n=x as Node;
    let next=parent;
    if(typeof n.kind==="string"){
      if(parent){const p=parents.get(x);parents.set(x,p===undefined||p===parent?parent:null);}
      if(n.kind==="identifier"&&n.name==="setmetatable")hasSetmetatable=true;
      if(n.kind==="call"&&n.args.length===2&&!n.open)calls.push(n);
      next=n;
    }
    for(const [k,v] of Object.entries(x)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const label of t.match(/[A-Za-z_]\w*/g)??[])types.add(label);
      }else pending.push([v,next]);
    }
  }
  if(!hasSetmetatable||!calls.length)return ast;
  const baseline=analyzeBindings(ast.body),owners=new Map<object,LexicalBinding|null>();
  if(baseline.bindings.length>3100||baseline.globalWrites.has("setmetatable")||
    ["getfenv","setfenv","_G"].some(n=>baseline.globals.has(n)))return ast;
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===b?b:null);
  }
  const isGlobal=(x:Expression,n:string,allowAlias=false):boolean=>{
    const e=bare(x);
    if(e.kind!=="identifier"||baseline.globalWrites.has(n))return false;
    if(e.name===n&&!owners.has(e))return true;
    const b=owners.get(e),d=b?.declaration;
    if(!allowAlias||!b||b.writes.length||d?.kind!=="local"||d.names.length!==1||d.values.length!==1)return false;
    const init=bare(d.values[0]!);
    return init.kind==="identifier"&&init.name===n&&!owners.has(init);
  };
  const installed=new Map<Fn,string|null>();
  for(const call of calls){
    if(!isGlobal(call.callee,"setmetatable",true))continue;
    const arg=bare(call.args[1]!);
    let table=arg;
    const stores:TableField[]=[];
    if(arg.kind==="identifier"){
      const b=owners.get(arg),d=b?.declaration;
      if(!b||b.writes.length||d?.kind!=="local"||d.values.length!==1||d.names.length!==1)continue;
      const use=b.reads.find(r=>r.node===arg&&r.scope===b.scope);
      const install=use?b.scope.statements.indexOf(use.statement):-1,declare=b.scope.statements.indexOf(d);
      if(install<0||declare<0||declare>=install)continue;
      let invalid=false;
      for(const r of b.reads){
        if(r===use)continue;
        const s=r.statement,pos=b.scope.statements.indexOf(s);
        if(r.scope!==b.scope||s.kind!=="assign"||s.targets.length!==1||s.values.length!==1||
          pos<=declare||pos>=install){invalid=true;break;}
        const target=s.targets[0]!;
        const name=target.kind==="property"&&bare(target.object)===r.node?target.name:
          target.kind==="index"&&bare(target.table)===r.node&&target.key.kind==="literal"&&typeof target.key.value==="string"?target.key.value:undefined;
        if(name===undefined){invalid=true;break;}
        stores.push({name,value:s.values[0]!});
      }
      if(invalid)continue;
      table=bare(d.values[0]!);
    }
    if(table.kind!=="table"||table.fields.some(f=>f.key&&f.key.kind!=="literal"))continue;
    const fields=[...table.fields,...stores];
    for(const field of fields){
      const kind=fieldName(field);
      if(typeof kind!=="string"||!roleKeys.has(kind)||fields.filter(f=>fieldName(f)===kind).length!==1)continue;
      let value:Expression|Statement=bare(field.value);
      if(value.kind==="identifier"){
        const b=owners.get(value);
        if(!b||b.writes.length||b.reads.length!==1||b.reads[0]?.node!==value)continue;
        value=b.declaration;
      }
      if(value.kind!=="function-expr"&&value.kind!=="function-decl"||!value.creationSite||
        (value.kind==="function-decl"&&!value.local))continue;
      const before=installed.get(value);
      installed.set(value,before!==undefined&&before!==kind?null:kind);
    }
  }
  const position=(r:Reference)=>{
    let ref:Node=r.node, p=parents.get(ref);
    for(let d=0;d<5&&p?.kind==="paren";d++){ref=p;p=parents.get(ref);}
    return {ref,p};
  };
  const receiverUse=(r:Reference):boolean=>{
    const {ref,p}=position(r);
    return p?.kind==="property"&&p.object===ref||p?.kind==="method-call"&&p.object===ref||p?.kind==="index"&&p.table===ref;
  };
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  let attempts=18;
  for(const param of baseline.bindings){
    if(!installed.size)break;
    if(param.declaration.kind!=="function-decl"&&param.declaration.kind!=="function-expr")continue;
    const f=param.declaration,kind=installed.get(f),index=param.declarationIndex;
    if(!kind||index===undefined||param.scope!==f.body||param.writes.length||nativeNames.has(param.name)||
      !/^(?:p|arg|a|b|c|object)\d*$/.test(param.name)||types.has(param.name)||
      param.reads.length===0||param.reads.some(r=>r.declarationRoot||owners.get(r.node)!==param))continue;
    const label=kind==="__tostring"&&index===0&&f.params.length===1&&param.reads.some(receiverUse)?"self":undefined;
    if(!label||types.has(label)||baseline.globals.has(label)||attempts--<=0)continue;
    // A display-sanitized AST can show a synthetic p even while the
    // raw active register has a different, syntactically valid label.
    // An inferred receiver role is not authority to overwrite it.
    const site=f.creationSite;
    if(!site)continue;
    const owner=raw.prototypes[site.ownerProtoId];
    const normalized=normal.prototypes[site.ownerProtoId]?.instructions.find(i=>i.pc===site.pc);
    const at=normalized&&owner?.instructions.find(i=>i.pc===(normalized.originalPc??normalized.pc));
    const k=at?.opcode===Opcode.DUPCLOSURE?owner?.constants[at.d]:undefined;
    const id=k?.kind==="closure"?k.protoId:at?.opcode===Opcode.NEWCLOSURE?owner?.childProtoIds[at.d]:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    if(!child||child.numParams!==1||child.isVararg||
       child.locals.some(l=>l.register===0&&l.startPc===0&&l.endPc>0&&l.name!==label))continue;
    const rename=(name:string)=>{f.params[index]=name;for(const r of param.reads)r.node.name=name;};
    rename(label);
    const after=analyzeBindings(ast.body);
    if(after.globals.size!==baseline.globals.size||[...baseline.globals].some(n=>!after.globals.has(n))||
      after.bindings.length!==baseline.bindings.length||baseline.bindings.some((a,i)=>{
        const b=after.bindings[i]!;
        return a.declaration!==b.declaration||a.scope!==b.scope||a.declarationIndex!==b.declarationIndex||a.captured!==b.captured||
          a.reads.length!==b.reads.length||a.writes.length!==b.writes.length||
          a.reads.some((r,k)=>key(r)!==key(b.reads[k]!))||a.writes.some((r,k)=>key(r)!==key(b.writes[k]!));
      }))rename(param.name);
  }
  return ast;
}
