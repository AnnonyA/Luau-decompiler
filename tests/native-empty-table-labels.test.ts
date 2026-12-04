import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Statement} from "../src/ast/Ast.ts";
import {restoreNativeEmptyTableLabels} from "../src/reconstruct/NativeEmptyTableLabels.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

function fixture(mode:"exact"|"early-read"|"shadow"|"global"|"different-scope"){
  const {module}=decode(proto({maxStackSize:4,locals:[
    {name:"ledger",register:0,startPc:6,endPc:7},
    {name:"seed",register:1,startPc:mode==="different-scope"?5:6,endPc:7},
  ],instructions:[
    abc(Opcode.NEWTABLE,0,0),0,abc(Opcode.NEWTABLE,1,1),0,
    mode==="early-read"?abc(Opcode.MOVE,2,0):ad(Opcode.LOADN,2,4),
    abc(Opcode.SETTABLEN,2,1,0),
    abc(Opcode.RETURN,0,3),
  ]}));
  const p=module.prototypes[module.mainProtoId]!;
  p.lineInfo={lineGapLog2:0,deltas:new Uint8Array(p.code.length),absolute:new Int32Array(p.code.length)};
  const decl:Extract<Statement,{kind:"local"}>={
    kind:"local",names:["map"],values:[{kind:"table",fields:[],nativeTableSite:{ownerProtoId:p.id,pc:0,register:0}}],
  };
  const access=ident("map");
  const read:Statement={kind:"expression-stmt",expression:{kind:"call",callee:ident("observe"),
    args:mode==="global"?[ident("ledger"),access]:[access]}};
  const body:Statement[]=mode==="shadow"
    ? [decl,{kind:"do",body:block([{kind:"local",names:["ledger"],values:[lit(42)]},read])}]
    : [decl,read];
  return {module,decl,access,ast:chunk(body)};
}

it("uses the exact native parallel scope without moving or replacing the empty allocation",()=>{
  const {module,ast,decl,access}=fixture("exact"), allocation=decl.values[0];
  restoreNativeEmptyTableLabels(ast,module,module);
  expect(decl.names).toEqual(["ledger"]);
  expect(decl.values[0]).toBe(allocation);
  expect(access.name).toBe("ledger");
  expect(decl.debugDeclaration).toMatchObject({register:0,startPc:6,endPc:7});
  expect(printLuau(ast)).toBe("local ledger = {}\nobserve(ledger)\n");
});

it.each(["early-read","shadow","global","different-scope"] as const)("does not rename without a hygienic paired scope (%s)",mode=>{
  const {module,ast,decl,access}=fixture(mode), before=printLuau(ast);
  restoreNativeEmptyTableLabels(ast,module,module);
  expect(decl.names).toEqual(["map"]);
  expect(access.name).toBe("map");
  expect(printLuau(ast)).toBe(before);
});
