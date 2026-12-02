import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
function program(open:boolean,preassigned=false){
  const fields=Array.from({length:16},(_,i)=>preassigned&&i===0?"prior":`mark("item${i+1}",${i+1})`).join(",\n    ");
  const tail='packet("x",nil,"z",nil)';
  return `local events={}
local function mark(label,value)
    events[#events+1]=label
    return value
end
local function packet(...)
    events[#events+1]="tail"
    return ...
end
${preassigned?'local prior=mark("item1",1)':""}
local t={
    ${fields},
    [2]=mark("overwrite",999),
    fence=mark("key",101),
    ${open?tail:"("+tail+")"}
}
print(table.concat(events,"|"))
for i=1,20 do print(i,rawget(t,i)) end
print("fence",t.fence)
${preassigned?'print("prior",prior)':""}
return rawget(t,17),rawget(t,18),rawget(t,19),rawget(t,20)
`;
}
it.skipIf(!compiler||!vm)("keeps the allocation, offsets and nil holes across two native constructor chunks",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-chunked-record-")),path=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2])for(const open of [false,true]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const compile=(source:string)=>{
      writeFileSync(path,source);
      return execFileSync(compiler!,["--binary",...flags,path]);
    };
    const run=(source:string)=>{
      writeFileSync(path,`local r=table.pack(assert(loadstring(${JSON.stringify(source)}))())
print(r.n,table.unpack(r,1,r.n))`);
      return execFileSync(vm!,[...flags,path],{encoding:"utf8",timeout:5000});
    };
    const expectedLayout=(bytes:Uint8Array)=>{
      const {module}=decodeBytecode(bytes);
      const native=module.prototypes[module.mainProtoId]!.instructions.filter(op=>op.opcode===Opcode.SETLIST);
      expect(native).toHaveLength(2);
      expect(native[1]!.a).toBe(native[0]!.a);
      expect(native.map(op=>[op.c,op.aux])).toEqual([[17,1],[open?0:2,17]]);
    };
    const source=program(open),bytes=compile(source);
    const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    const before=run(source);
    expect(run(result.source)).toBe(before);
    expect(before).toContain("\n2\t999\n");
    expect(before).toContain("item16|overwrite|key|tail\n");
    expect(before).toContain(open?"4\tx\tnil\tz\tnil":"4\tx\tnil\tnil\tnil");
    expectedLayout(bytes);
    expectedLayout(compile(result.source));
    if(o<=1)expect(result.source).not.toMatch(/^local \w+ = (?:\(true and )?mark/gm);
    if(o===2){
      expect(result.source).toContain("--!optimize 2");
      expect(result.source.match(/mark\("item/g)).toHaveLength(16);
      expect(result.source).not.toMatch(/^.+\] = "item[0-9]+"/m);
    }
    if(o===0&&g===2){
      const negative=program(open,true),review=decompile(compile(negative),parseQueryOptions(new URLSearchParams()));
      if(!review.ok)throw Error(review.error);
      expect(review.source).toMatch(/local prior\s*=/);
      expect(run(review.source)).toBe(run(negative));
      expectedLayout(compile(review.source));
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
