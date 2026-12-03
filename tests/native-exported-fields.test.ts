import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(name:string)=>readFileSync(new URL("./fixtures/native-exported-fields/"+name,import.meta.url));
const matrix=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(debug=>["member","literal"].map(kind=>({opt,debug,kind}))));
it.each(matrix)("preserves the $kind exported field and its bindings in $opt$debug",({kind,opt,debug})=>{
  const stem=kind+"-"+opt+debug+".luauc";
  const bytes=read(stem);
  const expected=read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+stem))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  if(kind==="member"&&opt!=="O0"){
    expect(result.source).toMatch(/function (module|Module)\.swap\(/);
    expect(result.source).toMatch(/\b(p|nextProvider)\.start\(\)/);
    expect(result.source).not.toMatch(/\((p|nextProvider)\.start\)/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-exported-field-"));
  try{
    const script=join(dir,"trace.luau");
    const run=(source:string)=>{
      writeFileSync(script,`
local outside = {}
local module = setfenv(assert(loadstring(${JSON.stringify(source)})), setmetatable({Module=outside}, {__index=getfenv()}))()
${kind==="literal"?`
assert(module.probe() == outside and module.check() == module)
print("capture",debug.info(module.probe,"n"),debug.info(module.check,"n"))`:`
local seen, stopFailure, startFailure = {}, {}, {}
local throwStop, throwStart = true, true
local function object(label)
    return setmetatable({}, {__index=function(_,name)
        table.insert(seen,label .. ":" .. name)
        return function(...)
            assert(select("#",...)==0)
            if label=="first" and name=="stop" and throwStop then
                throwStop=false
                error(stopFailure,0)
            end
            if label=="second" and name=="start" and throwStart then
                throwStart=false
                error(startFailure,0)
            end
        end
    end})
end
local a,b=object("first"),object("second")
assert(module.version==1 and module.swap(a)==nil and module.peek()==a)
local ok,err=pcall(module.swap,b)
assert(not ok and err==stopFailure and module.peek()==a)
local ok2,err2=pcall(module.swap,b)
assert(not ok2 and err2==startFailure and module.peek()==b)
assert(module.swap(nil)==b and module.peek()==nil)
print(table.concat(seen,","),debug.info(module.swap,"n"))`}
`);
      return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
