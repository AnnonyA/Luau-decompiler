import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {ident,lit,type Expression,type LocalDeclaration} from "../src/ast/Ast.js";
import {foldSingleGuardScratch} from "../src/reconstruct/Reconstructor.js";

const scratch = ():LocalDeclaration=>({
  kind:"local",names:["receiver"],values:[{kind:"property",object:ident("opts"),name:"skip"}],
  definition:{prototypeId:0,pc:4,register:9},
});
const key = ():Expression=>({kind:"binary",op:"..",left:ident("n"),right:lit("*")});
const access = (table:Expression):Expression=>({kind:"index",table,key:key()});

it("keeps the receiver lookup before the potentially effectful key",()=>{
  const test:Expression={kind:"unary",op:"not",argument:access(ident("receiver"))};
  expect(foldSingleGuardScratch([scratch()],test)).toEqual({
    kind:"unary",op:"not",argument:access(scratch().values[0]!),
  });
});

it("does not cross another lookup, duplicate a read, or undo source-local evidence",()=>{
  const first=access(ident("outer"));
  expect(foldSingleGuardScratch([scratch()],{kind:"binary",op:"==",left:first,right:ident("receiver")})).toBeUndefined();
  expect(foldSingleGuardScratch([scratch()],{kind:"binary",op:"==",left:ident("receiver"),right:ident("receiver")})).toBeUndefined();
  expect(foldSingleGuardScratch([{...scratch(),preserveEvaluationOrder:true}],access(ident("receiver")))).toBeUndefined();
  const named=scratch();
  named.definition={...named.definition!,debugName:"receiver"};
  expect(foldSingleGuardScratch([named],access(ident("receiver")))).toBeUndefined();
});

it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])(
  "rebuilds the guarded lookup once on the frozen %s bytecode",
  profile => {
    const fixture = (name: string) =>
      readFileSync(new URL(`fixtures/guard-scratch/${name}`,import.meta.url));
    const name = `${profile}.luauc`;
    const bytecode = fixture(name);
    const expectedHash = fixture("sha256.txt").toString().split("\n")
      .find(line => line.endsWith(`  ${name}`))?.split("  ")[0];
    expect(createHash("sha256").update(bytecode).digest("hex")).toBe(expectedHash);
    const result = decompile(bytecode,{opcodeEncoding:"official"});
    if (!result.ok) throw new Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source.match(/\.skip\[\w+ \.\. "\*"\]/g)).toHaveLength(1);
    expect(result.source.match(/\("schema", "n\/a"\)/g)).toHaveLength(1);
  },
);
