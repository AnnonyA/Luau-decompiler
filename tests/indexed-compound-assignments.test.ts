import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";
import { recoverIndexedCompoundAssignments } from "../src/ast/IndexedCompoundAssignments.js";
import { block, chunk, ident, lit, type Expression, type Statement } from "../src/ast/Ast.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/indexed-compound-assignments/${name}`, import.meta.url));
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];
it.each(profiles)("preserves one lvalue packet, distinct receiver calls and throwing RHS (%s)", profile => {
  const bytes = read(profile+".luauc");
  const hash = read("sha256.txt").toString().split("\n").find(line=>line.endsWith(profile+".luauc"))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
  const out = decompile(bytes, {opcodeEncoding:"official"});
  if (!out.ok) throw new Error(out.error);
  expect(out.validation).toEqual([]);
  if (profile.startsWith("O2")) expect(out.source).not.toMatch(/\w+\[\w+\] \+=/); // Inlined RHS has intervening effects.
  else expect(out.source).toMatch(/\w+\[\w+\] \+=/);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "indexed-compound-"));
  try {
    const original = join(dir, "original.luau"), rebuilt = join(dir, "rebuilt.luau");
    writeFileSync(original, read("original.luau"));
    writeFileSync(rebuilt, out.source);
    const run = (path:string) => execFileSync(vm, ["-"+profile.slice(0,2), path], {encoding:"utf8",timeout:5000});
    const trace = run(original);
    expect(trace).toContain("two\ttrue\tfalse\t12\tnil\treceiver:1,key,receiver:2,key,lookup:second:slot,rhs,add:7,store:first:slot");
    expect(trace).toContain("throw\tfalse\ttrue\tnil\tnil\treceiver:1,key,lookup:first:slot,rhs\n");
    expect(run(rebuilt)).toBe(trace);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

const lookup=(table:string,key:string):Expression=>({kind:"index",table:ident(table),key:ident(key)});
const decl=(name:string,value:Expression):Statement=>({kind:"local",names:[name],values:[value]});
const assignment=(table:string,key:string,lhsTable=table,lhsKey=key):Statement=>({
  kind:"assign",targets:[lookup(table,key)],
  values:[{kind:"binary",op:"+",left:lookup(lhsTable,lhsKey),right:{kind:"call",callee:ident("rhs"),args:[],open:false}}],
});
it("requires identical lexical cells, rejecting captured keys and independently evaluated accessors",()=>{
  const setup = [decl("receiver", {kind:"table",fields:[]}),decl("key",lit(1)),decl("other",lit(1))];
  const exact = chunk([...setup,assignment("receiver","key")]);
  expect(recoverIndexedCompoundAssignments(exact).body.statements.at(-1)?.kind).toBe("compound-assign");
  const different = chunk([...setup,assignment("receiver","key","receiver","other")]);
  expect(recoverIndexedCompoundAssignments(different)).toBe(different);
  const captured = chunk([...setup,decl("mutate",{kind:"function-expr",params:[],isVararg:false,
    body:block([{kind:"assign",targets:[ident("key")],values:[lit(2)]}])}),assignment("receiver","key")]);
  expect(recoverIndexedCompoundAssignments(captured)).toBe(captured);
  const globals = chunk([...setup,assignment("unknown","key")]);
  expect(recoverIndexedCompoundAssignments(globals)).toBe(globals);
});

it("retains right-associated concatenation and its metamethod order",()=>{
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(),"indexed-concat-"));
  const prefix = `
local function part(name)
  return setmetatable({ name = name }, {__concat = function(a,b)
      print(a.name, b.name)
      return part("("..a.name..b.name..")")
  end})
end
local receiver = {part("A")}
local key = 1
local left, right = part("B"), part("C")
`;
  try {
    for (const statement of ["receiver[key] = receiver[key] .. left .. right", "receiver[key] ..= left .. right"]) {
      const path=join(dir,"concat.luau");
      writeFileSync(path,prefix+statement+"\nprint(receiver[key].name)\n");
      for (const opt of ["-O0","-O2"])
        expect(execFileSync(vm,[opt,path],{encoding:"utf8",timeout:5000})).toBe("B\tC\nA\t(BC)\n(A(BC))\n");
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
