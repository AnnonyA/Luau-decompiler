import type { ControlFlowGraph } from "./ControlFlowGraph.js";

export interface DominatorTree {
  idom: number[];
  children: number[][];
  dominates: (a: number, b: number) => boolean;
  dominanceFrontier: number[][];
}

export interface PostDominatorTree {
  ipdom: number[];
  children: number[][];
  postDominates: (a: number, b: number) => boolean;
}

export function computeDominators(cfg: ControlFlowGraph): DominatorTree {
  const n = cfg.blocks.length;
  const idom = new Array<number>(n).fill(-1);
  const reachable = cfg.blocks.filter((block) => !block.unreachable).map((block) => block.id);
  if (reachable.length === 0) {
    return emptyTree(n);
  }

  const rpo = reversePostOrder(cfg, cfg.entry, (block) => block.successors);
  const indexOf = new Map<number, number>();
  rpo.forEach((id, index) => indexOf.set(id, index));
  idom[cfg.entry] = cfg.entry;

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of rpo) {
      if (id === cfg.entry) {
        continue;
      }
      const preds = cfg.blocks[id]!.predecessors.filter((pred) => idom[pred] !== -1);
      if (preds.length === 0) {
        continue;
      }
      let newIdom = preds[0]!;
      for (let i = 1; i < preds.length; i++) {
        newIdom = intersect(preds[i]!, newIdom, idom, indexOf);
      }
      if (idom[id] !== newIdom) {
        idom[id] = newIdom;
        changed = true;
      }
    }
  }

  const children = Array.from({ length: n }, () => [] as number[]);
  for (const id of reachable) {
    if (id !== cfg.entry && idom[id] !== -1 && idom[id] !== id) {
      children[idom[id]!]!.push(id);
    }
  }

  const frontier = computeDominanceFrontiers(cfg, idom);
  return {
    idom,
    children,
    dominates: indexAncestry(idom, children),
    dominanceFrontier: frontier,
  };
}

export function computePostDominators(cfg: ControlFlowGraph): PostDominatorTree {
  const n = cfg.blocks.length;
  const ipdom = new Array<number>(n).fill(-1);
  const reachable = cfg.blocks.filter((block) => !block.unreachable).map((block) => block.id);
  const exits = cfg.exits.length > 0 ? cfg.exits : reachable.filter((id) => cfg.blocks[id]!.successors.length === 0);
  if (exits.length === 0) {
    return { ipdom, children: Array.from({ length: n }, () => []), postDominates: () => false };
  }

  // Post-dominators of the original graph are dominators of the reversed graph,
  // computed from a virtual exit node that every exit block connects to.
  const virtualExit = n;
  const reversedSuccessors: number[][] = Array.from({ length: n + 1 }, () => []);
  for (const block of cfg.blocks) {
    for (const pred of block.predecessors) {
      reversedSuccessors[block.id]!.push(pred);
    }
  }
  for (const exit of exits) {
    reversedSuccessors[exit]!.push(virtualExit);
  }

  const rpo = reversePostOrderOn(
    n + 1,
    virtualExit,
    (id) => (id === virtualExit ? exits : reversedSuccessors[id]!),
    new Set(reachable),
  );
  const indexOf = new Map<number, number>();
  rpo.forEach((id, index) => indexOf.set(id, index));

  const working = new Array<number>(n + 1).fill(-1);
  working[virtualExit] = virtualExit;
  for (const exit of exits) {
    working[exit] = virtualExit;
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of rpo) {
      if (id === virtualExit || working[id] === virtualExit) {
        continue;
      }
      // Predecessors in the reversed graph are the original successors.
      const preds = (cfg.blocks[id]?.successors ?? []).filter((pred) => working[pred] !== -1);
      if (preds.length === 0) {
        continue;
      }
      let newIdom = preds[0]!;
      for (let i = 1; i < preds.length; i++) {
        newIdom = intersect(preds[i]!, newIdom, working, indexOf);
      }
      if (working[id] !== newIdom) {
        working[id] = newIdom;
        changed = true;
      }
    }
  }

  const children = Array.from({ length: n }, () => [] as number[]);
  for (let id = 0; id < n; id++) {
    const post = working[id];
    ipdom[id] = post === undefined || post === virtualExit || post === -1 ? -1 : post;
    if (ipdom[id] !== -1 && ipdom[id] !== id) {
      children[ipdom[id]!]!.push(id);
    }
  }
  return {
    ipdom,
    children,
    postDominates: indexAncestry(ipdom, children),
  };
}

function reversePostOrderOn(
  size: number,
  start: number,
  next: (id: number) => number[],
  allowed: Set<number>,
): number[] {
  const seen = new Set<number>();
  const order: number[] = [];
  const visit = (id: number): void => {
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    for (const succ of next(id)) {
      if (succ < size && (succ === start || allowed.has(succ))) {
        visit(succ);
      }
    }
    order.push(id);
  };
  visit(start);
  return order.reverse();
}

function emptyTree(n: number): DominatorTree {
  return {
    idom: new Array(n).fill(-1),
    children: Array.from({ length: n }, () => []),
    dominates: () => false,
    dominanceFrontier: Array.from({ length: n }, () => []),
  };
}

function reversePostOrder(
  cfg: ControlFlowGraph,
  start: number,
  next: (block: { successors: number[]; predecessors: number[] }) => number[],
): number[] {
  const seen = new Set<number>();
  const order: number[] = [];
  const visit = (id: number): void => {
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    const block = cfg.blocks[id];
    if (!block) {
      return;
    }
    for (const succ of next(block)) {
      visit(succ);
    }
    order.push(id);
  };
  visit(start);
  return order.reverse();
}

function intersect(b1: number, b2: number, idom: number[], indexOf: Map<number, number>): number {
  let finger1 = b1;
  let finger2 = b2;
  while (finger1 !== finger2) {
    while ((indexOf.get(finger1) ?? Infinity) > (indexOf.get(finger2) ?? Infinity)) {
      finger1 = idom[finger1]!;
      if (finger1 === -1) {
        return finger2;
      }
    }
    while ((indexOf.get(finger2) ?? Infinity) > (indexOf.get(finger1) ?? Infinity)) {
      finger2 = idom[finger2]!;
      if (finger2 === -1) {
        return finger1;
      }
    }
  }
  return finger1;
}

/** Number the existing forest once. A subtree occupies one contiguous
 * interval, so repeated queries need neither a parent walk nor a Set. */
function indexAncestry(parents: readonly number[], children: readonly number[][]): (a: number, b: number) => boolean {
  const start = new Uint32Array(parents.length);
  const end = new Uint32Array(parents.length);
  const work: number[] = [];
  let next = 1;
  for (let root = 0; root < parents.length; root++) {
    if (parents[root] !== -1 && parents[root] !== root) continue;
    work.push(root);
    while (work.length > 0) {
      const id = work.pop()!;
      if (id < 0) {
        end[~id] = next;
        continue;
      }
      start[id] = next++;
      work.push(~id);
      const child = children[id]!;
      for (let i = child.length - 1; i >= 0; i--) work.push(child[i]!);
    }
  }
  return (a, b) => {
    if (a === b) return true;
    const from = start[a], to = start[b];
    return from !== undefined && to !== undefined && from !== 0 && from <= to && to < end[a]!;
  };
}

function computeDominanceFrontiers(cfg: ControlFlowGraph, idom: number[]): number[][] {
  const frontier = cfg.blocks.map(() => [] as number[]);
  for (const block of cfg.blocks) {
    if (block.unreachable || idom[block.id] === -1) {
      continue;
    }
    // Dead bytecode may still jump into a reachable join. Those edges are
    // not executable and must not create dominance frontiers or SSA phis.
    const reachablePreds = block.predecessors.filter((pred) => !cfg.blocks[pred]?.unreachable);
    // Entry has an implicit predecessor supplying parameters. A backedge
    // into entry is therefore a join even with one explicit predecessor.
    const entryJoin = block.id === cfg.entry && reachablePreds.length > 0;
    if (reachablePreds.length < 2 && !entryJoin) {
      continue;
    }
    for (const pred of reachablePreds) {
      let runner = pred;
      while (runner !== -1 && (entryJoin || runner !== idom[block.id])) {
        if (!frontier[runner]!.includes(block.id)) {
          frontier[runner]!.push(block.id);
        }
        if (idom[runner] === runner) break;
        runner = idom[runner]!;
      }
    }
  }
  return frontier;
}
