import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Statement} from "../src/ast/Ast.ts";
import {restoreNativeInlineArrayLabels} from "../src/reconstruct/NativeInlineArrayLabels.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

function fixture(mode:"exact"|"stale-field"|"twice"|"global"|"shadow"){
  const {module}=decode(proto({maxStackSize:4,constants:strings("first"),locals:[
    {name:"ROWS",register:0,startPc:5,endPc:mode==="twice"?10:9},
  ],children:[proto({numParams:1,instructions:[abc(Opcode.GETTABLEN,1,0,0),abc(Opcode.RETURN,1,2)]})],instructions:[
    abc(Opcode.NEWTABLE,0,0),1,ad(Opcode.LOADK,1,0),abc(Opcode.SETLIST,0,1,2),1,
    ad(Opcode.NEWCLOSURE,1,0),abc(Opcode.MOVE,2,0),abc(Opcode.CALL,1,2,2),
    ...(mode==="twice"?[abc(Opcode.MOVE,3,0)]:[]),abc(Opcode.RETURN,1,2),
  ]}));
  const p=module.prototypes[module.mainProtoId]!;
  p.lineInfo={lineGapLog2:0,deltas:new Uint8Array(p.code.length),absolute:new Int32Array(p.code.length)};
  const call={kind:"call" as const,callee:ident("parse"),
    args:[{kind:"table" as const,fields:[{value:lit(mode==="stale-field"?"changed":"first")}],
      nativeTableSite:{ownerProtoId:p.id,pc:0,register:0}}],
    evaluation:{ownerProtoId:p.id,pc:7,operandPcs:[5,0]},
  };
  const result:Statement={kind:"local",names:["result"],values:[call]};
  const parser:Statement={kind:"function-decl",local:true,name:"parse",params:["items"],isVararg:false,body:block([
    {kind:"return",values:[{kind:"index",table:ident("items"),key:lit(1)}]},
  ])};
  const body:Statement[]=mode==="global"?[result]:[parser,result];
  if(mode==="shadow")body.unshift({kind:"local",names:["ROWS"],values:[lit(0)]});
  return {module,ast:chunk(body),result,call};
}

it("restores one exact native string-array argument without moving the call",()=>{
  const {module,ast,result,call}=fixture("exact");
  const savedCall=call,savedTable=call.args[0];
  restoreNativeInlineArrayLabels(ast,module,module);
  expect(ast.body.statements[2]).toBe(result);
  expect(result.values[0]).toBe(savedCall);
  expect(ast.body.statements[1]).toMatchObject({kind:"local",names:["ROWS"],values:[savedTable]});
  expect(printLuau(ast)).toContain('local ROWS = { "first" }\nlocal result = parse(ROWS)');
});

it.each(["stale-field","twice","global","shadow"] as const)("keeps the argument inline without exact evidence (%s)",mode=>{
  const {module,ast}=fixture(mode), before=printLuau(ast);
  restoreNativeInlineArrayLabels(ast,module,module);
  expect(printLuau(ast)).toBe(before);
});
