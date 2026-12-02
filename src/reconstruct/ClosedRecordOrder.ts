import {analyzeBindings} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Key=string|number;
type Value=number|string|boolean|{fields:Map<Key,Value>};
const table=(v:Value|undefined):v is {fields:Map<Key,Value>}=>!!v&&typeof v==="object";
const legalKey=(v:unknown):v is Key=>typeof v==="string"||typeof v==="number"&&Number.isFinite(v)&&!Object.is(v,-0);
const alloc=(op:Opcode)=>op===Opcode.NEWTABLE||op===Opcode.DUPTABLE;
const fn=(op:Opcode)=>op===Opcode.NEWCLOSURE||op===Opcode.DUPCLOSURE;
function literal(e:Expression,fuel:{left:number},depth=0):Value|undefined{
  if(depth>8||--fuel.left<0)return;
  if(e.kind==="literal")
    return typeof e.value==="number"||typeof e.value==="string"||typeof e.value==="boolean"?e.value:undefined;
  if(e.kind!=="table")return;
  const fields=new Map<Key,Value>();
  for(const f of e.fields){
    const k=f.name??(f.key?.kind==="literal"?f.key.value:undefined);
    const v=literal(f.value,fuel,depth+1);
    if(!legalKey(k)||fields.has(k)||v===undefined)return;
    fields.set(k,v);
  }
  return {fields};
}
function equal(a:Value|undefined,b:Value,fuel:{left:number},depth=0):boolean{
  if(depth>8||--fuel.left<0)return false;
  if(!table(b))return Object.is(a,b);
  return table(a)&&a.fields.size===b.fields.size&&
    [...b.fields].every(([k,v])=>equal(a.fields.get(k),v,fuel,depth+1));
}

/** Restore a closed record's actual native position across only a proved
 * separate class initialization. No guessed method or source names. */
export function recoverClosedRecordOrder(ast:Chunk,mod:BytecodeModule):Chunk{
  const memo=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const norm=mod.prototypes[id]!,raw=normalizationSource(norm),ops=raw.instructions;
    const index=new Map(ops.map((op,i)=>[op.pc,i]));
    const sites=new Map(norm.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const jumps=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    return {raw,ops,index:(pc:number)=>index.get(sites.get(pc)??-1),jumps};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const ss=b.statements;
    for(let end=3;end<ss.length;end++){
      const current=ss[end]!;
      if(current.kind!=="local"||current.names.length!==1||current.values.length!==1||current.types?.some(Boolean))continue;
      const record=current.values[0]!,name=current.names[0]!;
      if(record.kind!=="table"||record.fields.length<2||!record.allocationSite)continue;
      const site=record.allocationSite;
      if(!mod.prototypes[site.ownerProtoId])continue;
      let before=end-1;
      while(before>=0&&end-before<=24){
        const s=ss[before]!;
        if(s.kind!=="function-decl"||s.local||s.creationSite?.ownerProtoId!==site.ownerProtoId)break;
        before--;
      }
      if(before===end-1||before<1||end-before>24)continue;
      const klass=ss[before-1]!,self=ss[before]!;
      if(klass.kind!=="local"||klass.names.length!==1||klass.values.length!==1||
         self.kind!=="assign"||self.targets.length!==1||self.values.length!==1)continue;
      const empty=klass.values[0]!,className=klass.names[0]!,target=self.targets[0]!,val=self.values[0]!;
      if(className===name||empty.kind!=="table"||empty.fields.length||
         empty.allocationSite?.ownerProtoId!==site.ownerProtoId||target.kind!=="property"||
         target.name!=="__index"||target.object.kind!=="identifier"||target.object.name!==className||
         val.kind!=="identifier"||val.name!==className)continue;
      if(!memo.has(site.ownerProtoId))memo.set(site.ownerProtoId,evidence(site.ownerProtoId));
      const {raw,ops,index,jumps}=memo.get(site.ownerProtoId)!;
      const start=index(site.pc),finish=index(empty.allocationSite.pc);
      if(raw.maxStackSize>180||start===undefined||finish===undefined||finish<=start||finish-start>140||
         !alloc(ops[start]!.opcode)||ops[start]!.a!==site.register)continue;
      const expected=literal(record,{left:80});
      if(!table(expected))continue;
      const cells=new Map<number,Value>(), parents=new Set<Value>();
      let good=true;
      for(let i=start;i<finish;i++){
        const op=ops[i]!;
        if(jumps.has(op.pc)||op.jumpTarget!==undefined){good=false;break;}
        if(alloc(op.opcode)){
          if(i>start&&op.a<=site.register){good=false;break;}
          const fields=new Map<Key,Value>();
          const template=raw.constants[op.d];
          if(op.opcode===Opcode.DUPTABLE){
            if(template?.kind!=="table"&&template?.kind!=="tableWithConstants"){good=false;break;}
            if(template.kind==="tableWithConstants"){
              if(template.entries.length>80){good=false;break;}
              for(const entry of template.entries){
                const k=raw.constants[entry.key],v=raw.constants[entry.value];
                if(entry.value<0||v?.kind==="nil")continue;
                if(k?.kind!=="string"||fields.has(k.value)||
                   v?.kind!=="number"&&v?.kind!=="string"&&v?.kind!=="boolean"){good=false;break;}
                fields.set(k.value,v.value);
              }
              if(!good)break;
            }
          }
          cells.set(op.a,{fields});continue;
        }
        let scalar:Value|undefined;
        const constant=raw.constants[op.constantIndex??-1];
        switch(op.opcode){
          case Opcode.LOADN:scalar=op.d;break;
          case Opcode.LOADB:if(op.c===0)scalar=op.b!==0;break;
          case Opcode.LOADK:case Opcode.LOADKX:
            if(constant?.kind==="string"||constant?.kind==="boolean"||constant?.kind==="number")scalar=constant.value;
            break;
          case Opcode.MOVE:scalar=cells.get(op.b);break;
          case Opcode.SETTABLEKS:case Opcode.SETTABLE:case Opcode.SETTABLEN:{
            const dst=cells.get(op.b),src=cells.get(op.a);
            const key=op.opcode===Opcode.SETTABLE?cells.get(op.c):op.opcode===Opcode.SETTABLEN?op.c+1:
              constant?.kind==="string"?constant.value:undefined;
            if(!table(dst)||src===undefined||!legalKey(key)||dst.fields.has(key)||parents.has(dst)||
               table(src)&&(op.a<=op.b||parents.has(src)))break;
            if(table(src))parents.add(src);
            dst.fields.set(key,src);continue;
          }
        }
        if(scalar===undefined||op.a<=site.register){good=false;break;}
        cells.set(op.a,scalar);
      }
      if(!good||!equal(cells.get(site.register),expected,{left:80}))continue;
      const op=ops[finish]!, i=ops[finish+1], slot=empty.allocationSite.register;
      const key=i&&raw.constants[i.constantIndex??-1];
      if(op.opcode!==Opcode.NEWTABLE||op.a!==slot||slot===site.register||jumps.has(op.pc)||
         i?.opcode!==Opcode.SETTABLEKS||jumps.has(i.pc)||i.a!==slot||i.b!==slot||
         key?.kind!=="string"||key.value!=="__index")continue;
      let cursor=finish+2;
      for(let j=before+1;j<end;j++){
        const method=ss[j]!;
        if(method.kind!=="function-decl"||!method.creationSite){good=false;break;}
        const parts=method.name.split(/[.:]/),create=ops[cursor];
        if(parts.length!==2||parts[0]!==className||index(method.creationSite.pc)!==cursor||!create||
           !fn(create.opcode)||create.a===slot||create.a===site.register||jumps.has(create.pc)){
          good=false;break;
        }
        cursor++;
        while(ops[cursor]?.opcode===Opcode.CAPTURE){
          const cap=ops[cursor++]!;
          if(cap.uses.includes(site.register)||jumps.has(cap.pc))good=false;
        }
        const store=ops[cursor++],key=store&&raw.constants[store.constantIndex??-1];
        if(!good||store?.opcode!==Opcode.SETTABLEKS||store.a!==create.a||store.b!==slot||
           jumps.has(store.pc)||key?.kind!=="string"||key.value!==parts[1]||
           analyzeBindings(block([method])).globals.has(name)){good=false;break;}
      }
      if(good)return {...b,statements:[...ss.slice(0,before-1),current,...ss.slice(before-1,end),...ss.slice(end+1)]};
    }
    return b;
  });
  return body===ast.body?ast:{...ast,body};
}
