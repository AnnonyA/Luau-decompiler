import {type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {mapStatementBlocks,mapStatementExpressions,mapChildExpressions} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

type Fn=Extract<Statement|Expression,{kind:"function-decl"|"function-expr"}>;
const binary=(op:"and"|"or",left:Expression,right:Expression):Expression=>({kind:"binary",op,left,right});
const scalar=(s:Statement|undefined)=>{
  const value=s?.kind==="return"&&s.values.length===1?s.values[0]:undefined;
  return value?.kind==="literal"&&typeof value.value!=="bigint"?value:undefined;
};

/** Native compilation can turn a single short-circuit value ladder into
 * separate RETURNs. Recover it only when each cut physically returns one
 * exact literal on the same original source line and no selected middle
 * value is false or nil. Comparisons and their metamethods retain order. */
export function recoverNativeReturnLadders(ast:Chunk,mod:BytecodeModule):Chunk{
  const anchor=new Map<number,ReturnType<typeof sites>>();
  function sites(p:Prototype){
    const raw=normalizationSource(p),entries=new Map(raw.instructions.map(op=>[op.pc,op]));
    const positions=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    return {raw,entries,positions};
  }
  function child(fn:Fn):Prototype|undefined{
    const loc=fn.creationSite,p=mod.prototypes[loc?.ownerProtoId??-1];
    if(!loc||!p)return;
    if(!anchor.has(p.id))anchor.set(p.id,sites(p));
    const {raw,entries,positions}=anchor.get(p.id)!;
    const create=entries.get(positions.get(loc.pc)??-1);
    if(!create)return;
    const k=raw.constants[create.d];
    const id=create.opcode===Opcode.NEWCLOSURE?raw.childProtoIds[create.d]:
      create.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    return mod.prototypes[id??-1];
  }
  function bodyRows(fn:Fn):Statement[]|undefined{
    const [root,...tail]=fn.body.statements;
    if(root?.kind!=="if"||root.branches.length<1||root.branches.length>10||
       root.consequent.statements.length!==1||root.branches.some(a=>a.body.statements.length!==1)||
       (root.alternate?root.alternate.statements.length!==1||tail.length!==0:tail.length!==1))return;
    const ends=[root.consequent.statements[0]!,...root.branches.map(a=>a.body.statements[0]!),
      root.alternate?.statements[0]??tail[0]!];
    const exits=ends.map(s=>scalar(s));
    if(exits.some(value=>!value)||exits.slice(0,-1).some(value=>value!.value===false||value!.value===null))return;
    const p=child(fn),raw=p&&normalizationSource(p);
    if(!raw?.lineInfo||raw.instructions.length>70||raw.feedback.length||fn.isVararg)return;
    const physical=raw.instructions.filter(op=>op.opcode===Opcode.RETURN);
    if(physical.length!==ends.length||physical.some(op=>op.b!==2))return;
    const line=lineAt(raw,physical[0]!.pc);
    if(!line||raw.instructions.some(op=>lineAt(raw,op.pc)!==line||
       op.jumpTarget!==undefined&&op.jumpTarget<=op.pc||op.opcode===Opcode.CAPTURE||op.opcode===Opcode.CLOSEUPVALS))return;
    // Every leaf must have a physical immediate producer for the exact
    // decoded scalar. This rules out a rendered approximation of a ret.
    const expected=exits.map(e=>e!.value);
    for(const op of physical){
      const producer=raw.instructions[raw.instructions.indexOf(op)-1];
      if(!producer||producer.a!==op.a)return;
      const k=raw.constants[producer.constantIndex??-1];
      const value=producer.opcode===Opcode.LOADN?producer.d:
        producer.opcode===Opcode.LOADNIL?null:
        producer.opcode===Opcode.LOADB&&producer.c===0?producer.b!==0:
        (producer.opcode===Opcode.LOADK||producer.opcode===Opcode.LOADKX)&&
        (k?.kind==="number"||k?.kind==="string"||k?.kind==="boolean")?k.value:undefined;
      const i=expected.findIndex(x=>Object.is(x,value));
      if(value===undefined||i<0)return;
      expected.splice(i,1);
    }
    const tests=[root.test,...root.branches.map(a=>a.test)];
    let value:Expression=exits.at(-1)!;
    for(let i=tests.length-1;i>=0;i--)value=binary("or",binary("and",tests[i]!,exits[i]!),value);
    return [{kind:"return",values:[value]}];
  }
  let changed=false;
  const expr=(e:Expression):Expression=>{
    if(e.kind==="function-expr"){
      const rows=bodyRows(e);
      if(rows){changed=true;return {...e,body:{...e.body,statements:rows}};}
      const body=e.body.statements.map(st);
      return body.every((r,i)=>r===e.body.statements[i])?e:{...e,body:{...e.body,statements:body}};
    }
    return mapChildExpressions(e,expr);
  };
  const st=(s:Statement):Statement=>{
    if(s.kind==="function-decl"){
      const rows=bodyRows(s);
      if(rows){changed=true;return {...s,body:{...s.body,statements:rows}};}
    }
    return mapStatementBlocks(mapStatementExpressions(s,expr),b=>{
      const rows=b.statements.map(st);
      return rows.every((r,i)=>r===b.statements[i])?b:{...b,statements:rows};
    });
  };
  const rows=ast.body.statements.map(st);
  return changed?{...ast,body:{...ast.body,statements:rows}}:ast;
}
