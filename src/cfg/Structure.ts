import type { ControlFlowGraph } from "./ControlFlowGraph.js";
import type { DominatorTree, PostDominatorTree } from "./Dominators.js";
import { followPureJumps, type NaturalLoop } from "./NaturalLoops.js";
import { Opcode } from "../decode/Opcode.js";

/**
 * Region-based control-flow structuring (Cifuentes 1993 / Phoenix 2013).
 *
 * Each 2-way branch is given a *follow* node — the first block that both arms
 * reach. Loops keep the follow computed from post-dominators. The reconstructor
 * uses these follows so `break` / `continue` / `if-then` line up with the
 * schemas a human wrote.
 */
export type RegionKind =
  | "if-then"
  | "if-then-else"
  | "while"
  | "repeat"
  | "infinite"
  | "numeric-for"
  | "generic-for"
  | "block"
  | "improper";

export interface StructuredRegion {
  kind: RegionKind;
  header: number;
  follow?: number;
  nodes: number[];
}

export interface StructureInfo {
  /** For every 2-successor block, the join that both arms reach. */
  ifFollow: Map<number, number>;
  /** Natural-loop header → first block after the loop. */
  loopFollow: Map<number, number>;
  /** Region identity disambiguates nested loops sharing a body header. */
  loopFollowByLoop: Map<NaturalLoop, number>;
  regions: StructuredRegion[];
}

export function structureControlFlow(
  cfg: ControlFlowGraph,
  dominators: DominatorTree,
  postDominators: PostDominatorTree,
  loops: NaturalLoop[],
): StructureInfo {
  const ifFollow = computeIfFollows(cfg, postDominators);
  const loopFollow = new Map<number, number>();
  const loopFollowByLoop = new Map<NaturalLoop, number>();
  for (const loop of loops) {
    const follow = followOfLoop(cfg, postDominators, loop, loops);
    if (follow !== undefined) {
      loopFollow.set(loop.header, follow);
      loopFollowByLoop.set(loop, follow);
    }
  }
  const regions = classifyRegions(cfg, ifFollow, loops, loopFollowByLoop);
  void dominators;
  return { ifFollow, loopFollow, loopFollowByLoop, regions };
}

/** Cifuentes: the follow of a 2-way node is its immediate post-dominator. */
export function computeIfFollows(cfg: ControlFlowGraph, postDominators: PostDominatorTree): Map<number, number> {
  const follows = new Map<number, number>();
  for (const block of cfg.blocks) {
    if (block.unreachable || block.successors.length !== 2) {
      continue;
    }
    const ipdom = postDominators.ipdom[block.id];
    if (ipdom !== undefined && ipdom >= 0 && ipdom < cfg.blocks.length && ipdom !== block.id) {
      follows.set(block.id, ipdom);
    }
  }
  return follows;
}

export function followOfLoop(
  cfg: ControlFlowGraph,
  postDominators: PostDominatorTree,
  loop: NaturalLoop,
  enclosingCandidates: readonly NaturalLoop[] = [],
): number | undefined {
  const latch = cfg.blocks[loop.latch];
  const opcode = latch?.instructions.at(-1)?.opcode;
  const iterationLoop = opcode === Opcode.FORGLOOP || opcode === Opcode.FORNLOOP;
  // A zero-or-one-iteration numeric region can have an unreachable FORNLOOP.
  // The prep and latch have the same normal exit (modulo pure jumps), but
  // the unreachable latch has no post-dominator. Use its reachable exit to
  // distinguish the shared continuation from a zero-trip-only tail.
  const exitWitness = opcode === Opcode.FORNLOOP && latch?.unreachable && latch.fallthrough !== undefined
    ? followPureJumps(cfg, latch.fallthrough) : loop.latch;
  // The body's first common block can still be inside the loop (for example
  // the join that materializes a predicate before an inlined early return).
  // Continue up the post-dominator tree to the first enclosing continuation.
  // A for body that always breaks has no path back to its latch, so its
  // internal joins may lie outside the natural-loop block set. Its follow
  // must also post-dominate the iterator's empty/exhausted path.
  let common = postDominators.ipdom[loop.header];
  const seen = new Set<number>();
  while (common !== undefined && common >= 0 && common < cfg.blocks.length &&
      (loop.blocks.includes(common) || (iterationLoop && !postDominators.postDominates(common, exitWitness))) &&
      !seen.has(common)) {
    seen.add(common);
    common = postDominators.ipdom[common];
  }
  if (common !== undefined && common >= 0 && common < cfg.blocks.length && !loop.blocks.includes(common) &&
      (!iterationLoop || postDominators.postDominates(common, exitWitness))) {
    return followPureJumps(cfg, common);
  }
  if (iterationLoop && latch?.fallthrough !== undefined) {
    // Inlined returns can bypass the exhaustion tail. The common continuation
    // owns both result definitions; the latch fallthrough is only one exit.
    return followPureJumps(cfg, latch.fallthrough);
  }
  const outside: number[] = [];
  for (const id of loop.blocks) {
    for (const succ of cfg.blocks[id]?.successors ?? []) {
      if (!loop.blocks.includes(succ)) {
        outside.push(followPureJumps(cfg, succ));
      }
    }
  }
  // A compound entry test may have no single conditional header. When an
  // early return prevents a common post-dominator, retain the unique
  // nonterminal exit as the continuation; returning arms stay in the loop.
  const exits = [...new Set(outside)];
  const returns = (first: number): boolean => {
    let current = first;
    const visited = new Set<number>();
    while (visited.size < 6 && !visited.has(current) && !loop.blocks.includes(current)) {
      visited.add(current);
      const block = cfg.blocks[current]!;
      if (block.instructions.at(-1)?.opcode === Opcode.RETURN) return true;
      if (block.successors.length !== 1) return false;
      current = block.successors[0]!;
    }
    return false;
  };
  const continuing = exits.filter(id => !returns(id));
  if (loop.kind === "while") {
    const exit = cfg.blocks[loop.header]?.successors.find(id => !loop.blocks.includes(id));
    if (exit !== undefined) {
      const headerFollow = followPureJumps(cfg, exit);
      const next = continuing[0];
      // A rotated inner repeat can put its early return on the natural
      // while header. When its only continuing edge resumes the enclosing
      // repeat's actual test, that test is the follow, not the early return.
      if (next !== undefined && continuing.length === 1 && returns(headerFollow) &&
          enclosingCandidates.some(outer => outer !== loop && outer.kind === "repeat" &&
            (outer.testBlock ?? outer.latch) === next &&
            loop.blocks.every(id => outer.blocks.includes(id)))) return next;
      return headerFollow;
    }
  }

  if (loop.kind === "repeat") {
    const testExits = cfg.blocks[loop.testBlock ?? loop.latch]?.successors.filter(id => !loop.blocks.includes(id)) ?? [];
    if (testExits.length === 1) {
      const testFollow = followPureJumps(cfg, testExits[0]!);
      // The strongest backedge may be a resource-exhaustion guard whose
      // opposite arm returns. Only prefer a different follow if that
      // different path demonstrably belongs to an enclosing iterator and
      // every other departure from the inner loop terminates the function.
      const next = continuing[0];
      if (next !== undefined && continuing.length === 1 && returns(testFollow) &&
          enclosingCandidates.some(outer => outer !== loop &&
            (outer.kind === "numeric-for" || outer.kind === "generic-for") &&
            outer.blocks.includes(next) && loop.blocks.every(id => outer.blocks.includes(id)))) return next;
      return testFollow;
    }
  }
  if (continuing.length === 1 && exits.length > 1) return continuing[0];
  return outside.sort((a, b) => a - b)[0];
}

function classifyRegions(
  cfg: ControlFlowGraph,
  ifFollow: Map<number, number>,
  loops: NaturalLoop[],
  loopFollow: Map<NaturalLoop, number>,
): StructuredRegion[] {
  const regions: StructuredRegion[] = [];
  const claimed = new Set<number>();

  const sortedLoops = [...loops].sort((a, b) => a.blocks.length - b.blocks.length);
  for (const loop of sortedLoops) {
    const kind: RegionKind =
      loop.kind === "numeric-for" || loop.kind === "generic-for" || loop.kind === "while" || loop.kind === "repeat" || loop.kind === "infinite"
        ? loop.kind
        : "improper";
    regions.push({ kind, header: loop.header, follow: loopFollow.get(loop), nodes: loop.blocks });
    for (const id of loop.blocks) {
      claimed.add(id);
    }
  }

  for (const [header, follow] of ifFollow) {
    const block = cfg.blocks[header];
    if (!block || block.successors.length !== 2) {
      continue;
    }
    const [a, b] = block.successors;
    const thenIsFollow = a === follow || b === follow;
    regions.push({
      kind: thenIsFollow ? "if-then" : "if-then-else",
      header,
      follow,
      nodes: [header, ...block.successors.filter((id) => id !== follow)],
    });
  }

  for (const block of cfg.blocks) {
    if (block.unreachable || claimed.has(block.id) || ifFollow.has(block.id)) {
      continue;
    }
    if (block.successors.length <= 1) {
      regions.push({ kind: "block", header: block.id, follow: block.successors[0], nodes: [block.id] });
    }
  }

  return regions;
}
