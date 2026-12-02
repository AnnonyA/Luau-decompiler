import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("uses one private fence only if it preserves the descendant's prior capture order",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-first-capture-")),file=join(dir,"run.luau");
  const yes=`--!optimize 2
local label = makeLabel()
local function protected(x, y)
    return reflect(x, y), nil
end
local function reader(n)
    local first, gap = (true and protected)(n, nil)
    local second = (true and protected)(n + 1, label)
    local third = (true and protected)(n + 2, label)
    return first, gap, second, nil, third
end
return reader
`;
  const no=yes.replace('local first, gap = (true and protected)(n, nil)',
    'local first, gap = pair(label, (true and protected)(n, nil))');
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target = assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'setfenv(target,setmetatable({makeLabel=function() return "marker" end,',
        '  reflect=function(n,y) print(n,y,debug.info(2,"n")); return n end,',
        '  pair=function(tag,...) print("pair",tag); return ... end,',
        '},{__index=getfenv()}))',
        'local reader=target(); local values=table.pack(reader(1)); print(values.n, table.unpack(values,1,values.n))',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    function structure(data:Uint8Array){
      const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
      const root=module.prototypes[module.mainProtoId]!;
      const child=module.prototypes.find(p=>p.debugName==="reader")!;
      const index=root.instructions.findIndex(op=>op.opcode===Opcode.NEWCLOSURE&&root.childProtoIds[op.d]===child.id||
        op.opcode===Opcode.DUPCLOSURE&&root.constants[op.d]?.kind==="closure"&&
        (root.constants[op.d] as {protoId:number}).protoId===child.id);
      expect(index).toBeGreaterThanOrEqual(0);
      const semanticRegister=(register:number)=>{
        const producer=root.instructions.slice(0,index).findLast(op=>op.defs.includes(register));
        if(producer?.opcode===Opcode.NEWCLOSURE)
          return "closure:"+module.prototypes[root.childProtoIds[producer.d]!]?.debugName;
        if(producer?.opcode===Opcode.DUPCLOSURE){
          const k=root.constants[producer.d];
          if(k?.kind==="closure")return "closure:"+module.prototypes[k.protoId]?.debugName;
        }
        if(producer?.opcode===Opcode.CALL){
          const prev=root.instructions.slice(0,root.instructions.indexOf(producer)).findLast(op=>op.defs.includes(producer.a));
          const key=prev?.constantIndex!==undefined?root.constants[prev.constantIndex]:undefined;
          if(key?.kind==="import")return "result:"+key.path.join(".");
          if(key?.kind==="string")return "result:"+key.value;
        }
        throw Error("unidentified capture producer "+register);
      };
      return {
        captures:root.instructions.slice(index+1,index+1+child.numUpvalues).map(op=>[op.opcode,op.a,semanticRegister(op.b)]),
        calls:child.instructions.filter(op=>op.opcode===Opcode.CALL).map(op=>[op.b,op.c]),
      };
    }
    for(const [src,alias] of [[yes,true],[no,false]] as const){
      const bytes=compile(src),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!out.ok)throw Error(out.error);
      expect(out.validation).toEqual([]);
      expect(/local protectedCall\d*\b/.test(out.source)).toBe(alias);
      expect(run(out.source)).toBe(run(src));
      expect(structure(compile(out.source)), "debug "+debug+" alias "+alias).toEqual(structure(bytes));
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
