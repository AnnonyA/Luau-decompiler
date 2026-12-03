import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/named-callee-lifetimes/${file}`,import.meta.url));
const matrix=["alias","direct"].flatMap(source=>["O0","O1","O2"].flatMap(opt=>["g1","g2"].map(debug=>({source,opt,debug}))));
it.each(matrix)("preserves authentic callee declarations and open call packs ($source $opt$debug)",({source,opt,debug})=>{
  const file=`${source}-${opt}${debug}.luauc`;
  const bytes=fixture(file);
  const reference=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+file))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(reference);
  const output=decompile(bytes,{opcodeEncoding:"official"});
  if(!output.ok)throw Error(output.error);
  expect(output.validation).toEqual([]);
  if(source==="alias"&&debug==="g2"){
    expect(output.source).toContain("local factory = loadFactory()");
    expect(output.source).toContain("return factory(makeArgument())");
  }else{
    expect(output.source).toContain("return loadFactory()(makeArgument())");
    expect(output.source).not.toContain("local factory");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-named-callee-"));
  try{
    writeFileSync(join(dir,"trace.luau"),`
local function run(f)
    local events = {}
    local function capture(...)
        local args = table.pack(...)
        events[#events+1] = "call:" .. args.n .. ":" .. tostring(args[2]) .. ":" .. tostring(args[3]) .. ":" .. tostring(args[4])
        return 5, nil, "last", nil
    end
    local env = {
        loadFactory = function() events[#events+1] = "early"; return capture end,
        makeArgument = function()
            events[#events+1] = "arg"
            return true, nil, 7, nil
        end,
    }
    local result = table.pack(setfenv(f, env)())
    print(table.concat(events, ","))
    print(result.n, result[1], result[2], result[3], result[4])
end
run(function()
${fixture(source+".luau")}
end)
run(function()
${output.source}
end)`);
    const lines=execFileSync(vm,["-"+opt,"trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
    expect(lines.slice(0,2)).toEqual(["early,arg,call:4:nil:7:nil","4\t5\tnil\tlast\tnil"]);
    expect(lines.slice(2)).toEqual(lines.slice(0,2));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
