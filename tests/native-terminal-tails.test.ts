import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverNativeTerminalTails} from "../src/reconstruct/NativeTerminalTails.js";

it.each(["common","different origin","different value","shadowed local"] as const)(
  "shares a native terminal region without changing bindings or execution (%s)", variant=>{
    const tail=(name:string,pc:number,n:number):Statement[]=>[
      {kind:"local",names:[name],values:[{kind:"call",callee:ident("touch"),args:[lit(n)],open:false,
        evaluation:{ownerProtoId:1,pc,operandPcs:[]}}]},
      {kind:"return",values:[{kind:"binary",op:"+",left:ident(name),right:ident("offset")}]},
    ];
    const definition:Statement={kind:"function-decl",name:"run",local:true,params:["flag"],isVararg:false,body:block([
      {kind:"local",names:["offset"],values:[lit(0)]},
      {kind:"if",test:variant==="shadowed local"?{kind:"binary",op:"==",left:ident("amount"),right:lit(33)}:ident("flag"),
        consequent:block(tail("inside",6,4)),branches:[]},
      {kind:"local",names:["amount"],values:[lit(7)]},
      {kind:"compound-assign",target:ident("offset"),op:"+",value:ident("amount")},
      ...tail("outside",variant==="different origin"?8:6,variant==="different value"?9:4),
    ])};
    const ast=chunk([
      ...(variant==="shadowed local"?[{kind:"local",names:["amount"],values:[lit(33)]} as Statement]:[]),
      definition,
    ]);
    const before=printLuau(ast);
    recoverNativeTerminalTails(ast);
    const after=printLuau(ast);
    if(variant==="common") {
      expect(after).toMatch(/local amount\n\s+if not flag then\n\s+amount = 7/u);
      expect(after.match(/= touch\(/g)).toHaveLength(1);
    } else expect(after).toBe(before);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-terminal-tails-"));
    try {
      const path=join(dir,"probe.luau");
      const run=(source:string)=>{
        writeFileSync(path,`local calls=0\nlocal function touch(n) calls+=1; print("touch",n); return n end\n${source}\nprint(run(true),run(false),calls)\n`);
        return execFileSync(vm,[path]);
      };
      expect(run(after)).toEqual(run(before));
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
