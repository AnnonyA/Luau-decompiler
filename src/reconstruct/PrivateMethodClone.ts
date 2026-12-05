import type {FunctionDeclaration} from '../ast/Ast.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule,type Prototype} from '../decode/Prototype.js';
import type {DecodedInstruction} from '../decode/DecodedInstruction.js';

const same=new Set([Op.GETUPVAL,Op.GETTABLEKS,Op.LOADK,Op.NAMECALL,Op.CALL,Op.JUMPIFNOT,Op.RETURN]);

function closure(root:Prototype,module:BytecodeModule,f:FunctionDeclaration) {
  const identity=f.closureIdentity;
  if(!identity||identity.ownerProtoId!==root.id)return;
  const child=module.prototypes[identity.childProtoId];
  const index=root.instructions.findIndex(i=>i.pc===identity.pc);
  const create=root.instructions[index];
  if(!child||!create||!child.lineInfo||child.isVararg||child.numUpvalues>6)return;
  const k=root.constants[create.d];
  if((create.opcode===Op.NEWCLOSURE?root.childProtoIds[create.d]:
    create.opcode===Op.DUPCLOSURE&&k?.kind==='closure'?k.protoId:undefined)!==child.id)return;
  const captures=root.instructions.slice(index+1,index+1+child.numUpvalues);
  if(captures.length!==child.numUpvalues||captures.some(x=>x.opcode!==Op.CAPTURE||x.a!==0))return;
  return {child,captures,index};
}

export function closedLiteralMethod(module:BytecodeModule,f:FunctionDeclaration):boolean {
  const root=module.prototypes[module.mainProtoId];
  if(!root)return false;
  const n=closure(root,module,f);
  if(!n||n.child.numUpvalues||n.child.numParams!==2)return false;
  const [tab,compare,no,yes,store,ret,...extra]=n.child.instructions;
  // Independent native check that the closed method cannot observe its frame:
  // compare fixed string formal, allocate one record, store one boolean, return one.
  return extra.length===0&&tab?.opcode===Op.DUPTABLE&&compare?.opcode===Op.JUMPXEQKS&&compare.a===1&&
    compare.jumpTarget===yes?.pc&&compare.aux!==undefined&&compare.aux<0x80000000&&
    n.child.constants[compare.aux]?.kind==='string'&&no?.opcode===Op.LOADB&&no.b===0&&no.c===1&&
    yes?.opcode===Op.LOADB&&yes.a===no.a&&yes.b===1&&yes.c===0&&
    store?.opcode===Op.SETTABLEKS&&store.a===no.a&&store.b===tab.a&&
    ret?.opcode===Op.RETURN&&ret.b===2&&ret.a===tab.a;
}

function key(p:Prototype,i:DecodedInstruction) {
  const k=p.constants[i.opcode===Op.LOADK?i.d:i.aux!];
  return k?.kind==='string'?k.value:undefined;
}

/** Match a finite, forward copied helper with native lines and branch edges.
 * Track the register provenance of every operand on each route, treating the
 * final result register as the replacement for the helper's scalar return. */
export function privateMethodClone(module:BytecodeModule,helper:FunctionDeclaration,caller:FunctionDeclaration):boolean {
  const root=module.prototypes[module.mainProtoId];
  if(!root||root.instructions.length>12000)return false;
  const h=closure(root,module,helper),c=closure(root,module,caller);
  if(!h||!c||h.index>=c.index||h.child.numParams||!h.captures.length||h.captures.length!==c.captures.length||
     h.captures.some((x,i)=>x.b!==c.captures[i]!.b))return false;
  const a=h.child.instructions,b=c.child.instructions;
  if(a.length<12||a.length>34||b.length>180||a.some(i=>!same.has(i.opcode)))return false;
  if(a.filter(i=>i.opcode===Op.CALL).length!==1||a.filter(i=>i.opcode===Op.RETURN).length!==3||
     a.at(-1)?.opcode!==Op.RETURN)return false;
  const starts=a.map(i=>lineAt(h.child,i.pc));
  if(new Set(starts).size<5||starts.includes(undefined))return false;
  const byPc=new Map(a.map((i,n)=>[i.pc,n]));
  let matches=0;
  for(let at=0;at+a.length<=b.length;at++){
    const end=at+a.length-1,first=b[at]!,join=b[end]!,result=b[end-1]!.a;
    if(first.opcode!==a[0]!.opcode||starts[0]!==lineAt(c.child,first.pc)||join.pc<=first.pc)continue;
    if(b.some((i,n)=>(n<at||n>=end)&&i.jumpTarget!==undefined&&i.jumpTarget>=first.pc&&i.jumpTarget<join.pc))continue;
    let structurally=true;
    for(let n=0;n<a.length-1;n++){
      const x=a[n]!,y=b[at+n]!;
      if(starts[n]!==lineAt(c.child,y.pc)||(x.opcode===Op.RETURN?y.opcode!==Op.JUMP:x.opcode!==y.opcode)){
        structurally=false;break;
      }
      if(x.opcode===Op.JUMPIFNOT){
        const destination=byPc.get(x.jumpTarget!);
        if(destination===undefined||destination<=n||y.jumpTarget!==b[at+destination]?.pc){structurally=false;break;}
      }else if(x.opcode===Op.RETURN&&(x.b!==2||y.jumpTarget!==join.pc)){structurally=false;break;}
    }
    if(!structurally)continue;
    const visited=new Set<number>();
    const work:Array<[number,Map<number,string>,Map<number,string>]>=[[0,new Map(),new Map()]];
    let budget=220,valid=true;
    while(work.length&&valid){
      if(--budget<0){valid=false;break;}
      const [n,l,r]=work.pop()!,x=a[n],y=b[at+n];
      if(!x||!y){valid=false;break;}
      visited.add(n);
      const eq=(p:number,q:number):boolean=>l.has(p)&&l.get(p)===r.get(q);
      const put=(name:string)=>{l.set(x.a,name);r.set(y.a,name);};
      if(x.opcode===Op.RETURN){valid=x.b===2&&eq(x.a,result);continue;}
      if(x.opcode===Op.GETUPVAL){valid=x.b===y.b&&x.b<h.child.numUpvalues;put('up'+x.b);}
      else if(x.opcode===Op.GETTABLEKS||x.opcode===Op.LOADK||x.opcode===Op.NAMECALL){
        const k=key(h.child,x);
        valid=k!==undefined&&k===key(c.child,y)&&(x.opcode===Op.LOADK||eq(x.b,y.b));
        const self=l.get(x.b);
        put('value'+n);
        if(x.opcode===Op.NAMECALL&&self!==undefined){l.set(x.a+1,self);r.set(y.a+1,self);}
      }else if(x.opcode===Op.CALL){
        valid=x.b===3&&y.b===3&&x.c===2&&y.c===2&&eq(x.a,y.a)&&eq(x.a+1,y.a+1)&&eq(x.a+2,y.a+2);
        put('call'+n);
      }else if(x.opcode===Op.JUMPIFNOT){
        valid=eq(x.a,y.a);
        work.push([byPc.get(x.jumpTarget!)!,new Map(l),new Map(r)]);
      }else valid=false;
      if(valid)work.push([n+1,l,r]);
    }
    if(valid&&visited.size===a.length)matches++;
  }
  return matches===1;
}
