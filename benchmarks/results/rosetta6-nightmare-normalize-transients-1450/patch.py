from pathlib import Path
import sys
p=Path(sys.argv[1])/'src/decode/NormalizeControlFlow.ts'
s=p.read_text(); pos=s.index('function normalizePrototype('); a,s=s[:pos],s[pos:]
def rep(x,y):
 global s
 assert s.count(x)==1,(s.count(x),x)
 s=s.replace(x,y,1)
start=s.index('  const numericCandidates = new Set(proto.locals')
end=s.index('  // FORNPREP',start)
s=s[:start]+'''  const numericCandidates = new Set<number>();
  if (proto.locals.length === 0 && proto.feedback.length === 0 &&
      original.some(i => i.opcode === Opcode.JUMPBACK)) {
    for (let n = 1; n < original.length; n++) {
      const i = original[n]!, move = original[n - 1]!;
      if ((i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT) &&
          move.opcode === Opcode.MOVE && move.a === i.a) numericCandidates.add(i.pc);
    }
  }
  const originalPcIndex = () => {
    const result = new Map<number, number>();
    for (let i = 0; i < original.length; i++) result.set(original[i]!.pc, i);
    return result;
  };
'''+s[end:]
rep('    let decision = branchOf(insn,facts.get(insn.pc)??new Map(),proto);','    const state = facts.get(insn.pc);\n    let decision = state === undefined ? undefined : branchOf(insn,state,proto);')
rep('      pcToIndex ??= new Map(original.map((op,i)=>[op.pc,i]));','      pcToIndex ??= originalPcIndex();')
rep('  const indexOf = new Map(original.map((insn, index) => [insn.pc, index]));','  const indexOf = pcToIndex ?? originalPcIndex();')
rep('''  const pinned = new Set(original.filter(insn => insn.opcode === Opcode.LOADB || isFastCall(insn.opcode))
    .flatMap(insn => insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));''','''  const pinned = new Set<number>();
  for (const insn of original) if (insn.jumpTarget !== undefined &&
      (insn.opcode === Opcode.LOADB || isFastCall(insn.opcode))) pinned.add(insn.jumpTarget);''')
start=s.index('    const seen = new Set<number>();',s.index('  const thread = (pc: number): number => {'))
end=s.index('    return pc;',start)
s=s[:start]+'''    // Ordinary destinations don't need a visited set.
    let seen: Set<number> | undefined;
    while (!seen?.has(pc) && !pinned.has(pc)) {
      const index = indexOf.get(pc), insn = index === undefined ? undefined : rewritten[index];
      if (!insn) break;
      const op = insn.opcode;
      if (op !== Opcode.NOP && op !== Opcode.JUMP && op !== Opcode.JUMPX) break;
      (seen ??= new Set()).add(pc);
      pc = op === Opcode.NOP ? original[index! + 1]?.pc ?? proto.code.length : insn.jumpTarget!;
    }
'''+s[end:]
p.write_text(a+s)
