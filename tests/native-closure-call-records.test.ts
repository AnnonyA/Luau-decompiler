import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/native-closure-call-records/${file}`,import.meta.url));
const cases=["literal","escaped"].flatMap(mode=>["O0","O1","O2"].flatMap(opt=>["g1","g2"].map(g=>({mode,opt,g}))));
it.each(cases)("replays $mode closure-record ownership in $opt$g",({mode,opt,g})=>{
  const stem=`${mode}-${opt}${g}.luauc`;
  const bytes=fixture(stem);
  const expected=fixture("sha256.txt").toString().split("\n").find(s=>s.endsWith("  "+stem))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  if(mode==="literal"&&opt!=="O0")expect(result.source).toMatch(/consum(?:e|er)\(\{\s*bump = function/);
  if(mode==="escaped")expect(result.source).toMatch(/observePartial\(\w+\)[\s\S]*consum(?:e|er)\(\w+\)/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-closure-call-records-"));
  try{
    writeFileSync(join(dir,"trace.luau"),`
local function run(loader)
    local trace, previous, pending = {}, nil, nil
    local env = setmetatable({
        selectConsumer = function()
            trace[#trace + 1] = "select"
            return function(record)
                trace[#trace + 1] = tostring(previous == record.bump) .. ":" .. tostring(pending == record)
                    .. ":" .. debug.info(record.bump, "n") .. ":" .. debug.info(record.read, "n")
                previous = record.bump
                return function(...)
                    local first, count = record.read()
                    local bumped = record.bump(3)
                    local current, after = record.read()
                    return first, count, bumped, current, after, select("#", ...), nil
                end
            end
        end,
        observePartial = function(record)
            trace[#trace + 1] = "partial:" .. tostring(record.read == nil)
            pending = record
        end,
    }, {__index=getfenv()})
    local construct = setfenv(loader, env)()
    local a, b = table.pack(construct(3)), table.pack(construct(7))
    print(table.concat(trace, ","))
    print(a.n, a[1], a[2], a[3], a[4], a[5], a[6], a[7])
    print(b.n, b[1], b[2], b[3], b[4], b[5], b[6], b[7])
end
run(function()
${fixture(mode+".luau")}
end)
run(function()
${result.source}
end)`);
    const output=execFileSync(vm,["-"+opt,"trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
    expect(output[0]).toBe(mode==="escaped"?
      "select,partial:true,false:true:bump:read,partial:true,false:true:bump:read":
      "select,false:false:bump:read,false:false:bump:read");
    expect(output.slice(1,3)).toEqual(["7\t3\t1\t6\t6\t2\t1\tnil","7\t7\t1\t10\t10\t2\t1\tnil"]);
    expect(output.slice(3)).toEqual(output.slice(0,3));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
