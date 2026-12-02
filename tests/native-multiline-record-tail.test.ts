import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("separates an authored multiline constructor from a later write to its key",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-record-tail-")),file=join(dir,"run.luau");
  try{
    const first=`local record = {
    ["nil"] = probe("one"),
    [2] = probe("two"),
}
record["nil"] = probe("later")
print(record["nil"], record[2], 7)
return record, nil
`;
    const duplicate=first.replace('}\nrecord["nil"] = probe("later")','    ["nil"] = probe("later"),\n}');
    function size(b:Uint8Array){
      const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
      return module.prototypes[module.mainProtoId]!.instructions.find(op=>op.opcode===Opcode.NEWTABLE)?.b;
    }
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      function compile(s:string){writeFileSync(file,s);
        return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});}
      function run(s:string){
        writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local env={probe=function(k) print("probe",k,debug.info(2,"f")==target);return k end}
setfenv(target,setmetatable(env,{__index=getfenv()}))
local p=table.pack(target())
print(p.n,p[1]["nil"],p[1][2],p[2])
`);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});}
      for(const [source,separate] of [[first,true],[duplicate,false]] as const){
        const bytes=compile(source),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
        if(!out.ok)throw Error(out.error);
        expect(out.validation).toEqual([]);
        if(opt===0) {
          expect(!!out.source.match(/^\w+\["nil"\] = probe\("later"\)$/m)).toBe(separate);
          expect(size(compile(out.source))).toBe(size(bytes));
        }
        expect(run(out.source)).toBe(run(source));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
