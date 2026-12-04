import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeDominators} from "../cfg/Dominators.js";
import {openTailsAt} from "../dataflow/OpenTails.js";
import {decodeCodeStream, type DecodedInstruction} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {CaptureType, encodeAd, isFastCall, Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const truthTest = (i: DecodedInstruction) => i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT;
type End = {state:Map<number,string>; effect:string; comparison:readonly [Opcode, string, string]; exits:readonly [number,number]};
const symbolic = (m:Map<number,string>, r:number) => m.get(r) ?? `r${r}`;

function numericLiteral(proto:Prototype, i:DecodedInstruction): number|undefined {
  if (i.opcode === Opcode.LOADN) return i.d;
  if (i.opcode !== Opcode.LOADK && i.opcode !== Opcode.LOADKX) return;
  const k = proto.constants[i.constantIndex ?? -1];
  if (k?.kind === "number" && Number.isFinite(k.value)) return k.value;
}

/** A peeled repeat's first trip can store one identical counter update
 * using a different scratch register. Prove the original polling header
 * runs the same arithmetic and ordered comparison on every incoming lane,
 * and discard only private scratch differences nobody can subsequently read. */
export function rejoinRepeatedFirstTrip(proto:Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1500 ||
      !ops.some(i => i.opcode === Opcode.JUMPBACK) || !ops.some(i => i.opcode === Opcode.ADD)) return proto;
  const cfg = buildControlFlowGraph(proto), dom = computeDominators(cfg);
  const refs = new Set(ops.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const windows = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
      ? [[i.pc,i.jumpTarget] as const] : []);
  const pinned = (pc:number) => windows.some(([a,b]) => a <= pc && pc <= b);
  const indices = new Map(ops.map((i, index) => [i.pc,index]));
  let tails: Map<number,number> | undefined;
  const pollHeads = new Set(ops.flatMap(i => i.opcode === Opcode.JUMPBACK && i.jumpTarget !== undefined ? [i.jumpTarget] : []));
  const next = (i:DecodedInstruction) => ops[(indices.get(i.pc) ?? -2) + 1]?.pc;
  const ordinary = (pc:number|undefined):number|undefined => {
    for (let n=0; pc!==undefined && n<6 && !pinned(pc); n++) {
      const i=ops[indices.get(pc) ?? -1];
      if (!i) return;
      if (i.opcode===Opcode.JUMP) pc=i.jumpTarget;
      else if (i.opcode===Opcode.NOP) pc=next(i);
      else return pc;
    }
  };

  const packet = (start:number): End[] | undefined => {
    const queue = [{pc:start, state:new Map<number,string>(), facts:new Map<string,boolean>(), effect:"", length:0}];
    const ends:End[] = [];
    for (let n=0; queue.length && n<60; n++) {
      const {pc,state,facts,effect,length}=queue.pop()!;
      const i=ops[indices.get(pc) ?? -1], fall=i && next(i);
      if (!i || fall===undefined || length>=20 || pinned(pc) || [...i.uses,...i.defs].some(r=>refs.has(r))) return;
      const enqueue = (target:number|undefined, trace=effect, data=state, evidence=facts) => {
        queue.push({pc:target??-1,state:data,facts:evidence,effect:trace,length:length+1});
      };
      const value = numericLiteral(proto,i);
      if (value!==undefined) {
        state.set(i.a,Object.is(value,-0) ? "n-0" : `n${value}`);
        enqueue(fall);
      } else if (i.opcode===Opcode.MOVE) {
        state.set(i.a,symbolic(state,i.b)); enqueue(fall);
      } else if (i.opcode===Opcode.ADD && !effect) {
        const arithmetic = JSON.stringify([symbolic(state,i.b),symbolic(state,i.c)]);
        state.set(i.a,"addition");
        enqueue(fall,arithmetic);
      } else if (i.opcode===Opcode.NOP || i.opcode===Opcode.JUMP) {
        enqueue(i.opcode===Opcode.NOP?fall:i.jumpTarget);
      } else if (truthTest(i)) {
        const operand=symbolic(state,i.a), known=operand.startsWith("n") ? true : facts.get(operand);
        for(const value of known===undefined?[false,true]:[known]) {
          const evidence = new Map(facts).set(operand,value);
          enqueue((i.opcode===Opcode.JUMPIF?value:!value)?i.jumpTarget:fall,effect,new Map(state),evidence);
        }
      } else if ((i.opcode===Opcode.JUMPIFEQ || i.opcode===Opcode.JUMPIFNOTEQ) && i.aux!==undefined && effect) {
        const a=ordinary(fall), b=ordinary(i.jumpTarget);
        if (a===undefined || b===undefined || a===b ||
            cfg.blocks[cfg.blockOfPc.get(a) ?? -1]?.startPc!==a ||
            cfg.blocks[cfg.blockOfPc.get(b) ?? -1]?.startPc!==b) return;
        ends.push({state,effect,comparison:[i.opcode,symbolic(state,i.a),symbolic(state,i.aux)],exits:[a,b]});
      } else {
        return;
      }
    }
    return !queue.length && ends.length ? ends : undefined;
  };

  const certainWrite = new Set([Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.LOADNIL,
    Opcode.LOADB, Opcode.MOVE, Opcode.GETIMPORT, Opcode.GETGLOBAL, Opcode.GETTABLEKS, Opcode.GETUPVAL]);
  const deadOn = (start:number, reg:number):boolean => {
    tails ??= openTailsAt(ops);
    const pending = [{pc:start, facts:new Map<number,boolean>()}], seen=new Set<string>();
    for (let steps=0; pending.length && steps<360; steps++) {
      const {pc,facts}=pending.pop()!;
      const key=`${pc}:${[...facts].sort((a,b)=>a[0]-b[0]).map(([r,v])=>`${r}=${+v}`).join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const i=ops[indices.get(pc) ?? -1];
      if (!i || i.uses.includes(reg) || isFastCall(i.opcode) || i.opcode===Opcode.FINCONSTRUCT) return false;
      const openBase = i.call?.argumentCount==="multret" ? i.a+1 :
        i.opcode===Opcode.RETURN && i.b===0 ? i.a :
        i.opcode===Opcode.SETLIST && i.c===0 ? i.b : undefined;
      if(openBase!==undefined && reg>=openBase && (tails.get(pc)??Infinity)>reg) return false;
      if (certainWrite.has(i.opcode) && i.defs.includes(reg)) continue;
      if (truthTest(i) && !refs.has(i.a)) {
        const known=facts.get(i.a);
        const routes = known===undefined ? [false,true] : [known];
        for (const truth of routes) {
          const destination = (i.opcode===Opcode.JUMPIF ? truth : !truth) ? i.jumpTarget : next(i);
          if (destination===undefined) return false;
          const copy = new Map(facts);
          if (copy.size>=5 && !copy.has(i.a)) copy.clear();
          copy.set(i.a,truth); pending.push({pc:destination,facts:copy});
        }
      } else {
        const moved=i.opcode===Opcode.MOVE ? facts.get(i.b) : undefined;
        const copy=new Map(facts);
        for (const d of i.defs) copy.delete(d);
        if (i.call || i.opcode===Opcode.GETVARARGS || isFastCall(i.opcode)) copy.clear();
        if (moved!==undefined && !refs.has(i.a)) copy.set(i.a,moved);
        for (const destination of successors(i,next(i))) pending.push({pc:destination,facts:copy});
      }
    }
    return !pending.length;
  };

  let code: Uint32Array|undefined;
  for (const block of cfg.blocks) {
    const select=block.instructions.at(-1);
    if (block.unreachable || !select || !truthTest(select) || pinned(select.pc)) continue;
    const yes=ordinary(select.jumpTarget), no=ordinary(next(select));
    if (yes===undefined || no===undefined || yes===no || pollHeads.has(yes)===pollHeads.has(no)) continue;
    const [header,copy] = pollHeads.has(yes) ? [yes,no] : [no,yes];
    const headBlock=cfg.blockOfPc.get(header);
    if (headBlock===undefined || dom.dominates(headBlock,block.id)) continue;
    const main=packet(header), alternate=packet(copy);
    if (!main || main.length!==1 || !alternate) continue;
    const canonical=main[0]!;
    if (!alternate.every(end => {
      if (end.effect!==canonical.effect || end.comparison.some((item,i)=>item!==canonical.comparison[i]) ||
          end.exits.some((item,i)=>item!==canonical.exits[i])) return false;
      for (const r of new Set([...end.state.keys(), ...canonical.state.keys()])) {
        if (symbolic(end.state,r)===symbolic(canonical.state,r)) continue;
        if (!end.exits.every(pc => deadOn(pc,r))) return false;
      }
      return true;
    })) continue;
    const delta=header-select.pc-1;
    if (delta < -32768 || delta > 32767) continue;
    code ??= proto.code.slice(); code[select.pc]=encodeAd(Opcode.JUMP,0,delta);
    break;
  }
  if (!code) return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for (const [n,i] of instructions.entries()) i.originalPc=ops[n]!.originalPc??i.pc;
  return {...proto,code,instructions};
}
