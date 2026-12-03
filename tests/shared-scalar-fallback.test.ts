import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {chunk,ident,type CallExpression} from "../src/ast/Ast.js";
import {recoverSharedScalarFallbacks} from "../src/ast/StructureRefinement.js";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/shared-scalar-fallback/${file}`,import.meta.url));
it.each(["select-O0g2","select-O2g2","distinct-O0g2","distinct-O2g2"])(
  "preserves the single call, fallback lookup order and scalar boundary for %s",stem=>{
    const distinct=stem.startsWith("distinct");
    const raw=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(hash);
    const result=decompile(raw,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(distinct)expect(result.source).toContain("provider.Missing");
    else expect(result.source).toMatch(/return payload\.Value == nil and provider\.None or \(?provider\.Some/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-scalar-fallback-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(distinct?"distinct.luau":"select.luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      const driver=`
local choose = require("./CHOSEN")
local function exercise(mode)
  local output, errorMarker, existing = {}, {}, {}
  local first = mode == "present" and "value" or nil
  local record = setmetatable({}, {__index = function(_, k)
    output[#output+1] = "read:" .. k
    return first
  end})
  local provider = setmetatable({}, {__index = function(_, k)
    output[#output+1] = "lookup:" .. k
    if k == "None" then return mode == "truthy" and existing or false end
    return function(value)
      output[#output+1] = "call:" .. k
      if mode == "throw" then error(errorMarker) end
      return value, nil, 99, nil
    end
  end})
  local out = table.pack(pcall(choose, provider, record))
  local value = out[2]
  print(mode, table.concat(output, ","), out.n, out[1],
      if value == errorMarker then "error-marker" elseif value == existing then "same-object" else tostring(value))
end
for _, mode in {"truthy", "fallback", "present", "throw"} do exercise(mode) end
`;
      const run=(name:string)=>{
        writeFileSync(join(dir,"trace.luau"),driver.replace("CHOSEN",name));
        return execFileSync(vm,["-O2","trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000});
      };
      const original=run("input");
      expect(original).toContain("truthy\tread:Value,lookup:None\t2\ttrue\tsame-object");
      expect(original).toContain(`fallback\tread:Value,lookup:None,lookup:${distinct?"Missing":"Some"},read:Value,call:${distinct?"Missing":"Some"}\t2\ttrue\tnil`);
      expect(original).toContain("present\tread:Value,lookup:Some,read:Value,call:Some\t2\ttrue\tvalue");
      expect(original).toContain("\t2\tfalse\terror-marker");
      expect(run("rebuilt")).toBe(original);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

it("does not join identically spelled calls from different native sites",()=>{
  const call=(pc:number):CallExpression=>({kind:"call",callee:ident("fallback"),args:[],open:false,
    evaluation:{ownerProtoId:0,pc,operandPcs:[0]}});
  const make=(a:number,b:number)=>chunk([{kind:"return",values:[{kind:"if-expr",test:ident("flag"),
    branches:[],consequent:{kind:"binary",op:"or",left:ident("value"),right:call(a)},alternate:call(b)}]}]);
  const distinct=make(3,9);
  expect(recoverSharedScalarFallbacks(distinct)).toBe(distinct);
  const same=make(3,3);
  expect(recoverSharedScalarFallbacks(same)).not.toBe(same);
});
