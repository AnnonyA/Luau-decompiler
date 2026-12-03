import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

/** Two fixed native returns are distinct statement-level exits in the
 * unoptimized literal-comparison shape. Optimized conditional values can
 * also return separately, so do not infer this from the RETURN count alone. */
export function nativeSeparateReturnSlots(raw:BytecodeModule,normal:BytecodeModule):ReadonlyMap<number,ReadonlySet<number>> {
  const out=new Map<number,Set<number>>();
  for(const p of raw.prototypes){
    if(!p.lineInfo)continue;
    const code=p.instructions,norm=normal.prototypes[p.id];
    if(!norm)continue;
    const inflow=new Map<number,number>();
    for(const x of code)if(x.jumpTarget!==undefined)inflow.set(x.jumpTarget,(inflow.get(x.jumpTarget)??0)+1);
    const mark=new Set<number>();
    for(let i=1;i+4<code.length;i++){
      const load=code[i-1]!,test=code[i]!,yes=code[i+1]!,r1=code[i+2]!,no=code[i+3]!,r2=code[i+4]!;
      if((test.opcode!==Opcode.JUMPIFEQ&&test.opcode!==Opcode.JUMPIFNOTEQ)||
        ![Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL,Opcode.LOADN].includes(load.opcode)||
        !test.uses.includes(load.a)||test.jumpTarget!==no.pc||
        yes.opcode!==Opcode.GETTABLEKS||no.opcode!==Opcode.GETTABLEKS||
        r1.opcode!==Opcode.RETURN||r2.opcode!==Opcode.RETURN||r1.b!==2||r2.b!==2||
        r1.a!==yes.a||r2.a!==no.a||r1.a!==r2.a||inflow.has(yes.pc)||inflow.has(r1.pc)||inflow.has(r2.pc)||
        inflow.get(no.pc)!==1)continue;
      const testLine=lineAt(p,test.pc),l1=lineAt(p,r1.pc),l2=lineAt(p,r2.pc);
      if(!testLine||l1===undefined||l2===undefined||l1<=testLine||l2<=l1||lineAt(p,yes.pc)!==l1||
        lineAt(p,no.pc)!==l2)continue;
      mark.add(r1.pc);mark.add(r2.pc);
    }
    if(!mark.size)continue;
    const sites=new Set(norm.instructions.filter(x=>x.opcode===Opcode.RETURN&&x.b===2&&mark.has(x.originalPc??x.pc)).map(x=>x.pc));
    if(sites.size)out.set(p.id,sites);
  }
  return out;
}
