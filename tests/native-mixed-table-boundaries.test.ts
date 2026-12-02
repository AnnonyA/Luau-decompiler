import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {lineAt} from "../src/decode/Prototype.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {mixedTableLastStore} from "../src/reconstruct/MixedTableBoundary.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("separates a native mixed constructor from a later write to an existing slot",()=>{
  const fixture=(overwrite:string)=>[
    'local function test(n, ...)',
    '    local tab = { ["alpha key"] = math.max(n, 1), [1e30] = false, [-1] = n, ["omega key"] = math.round(tonumber(" 7 ")) }',
    '    print("checkpoint", ...)',
    `    tab[${JSON.stringify(overwrite)}] = math.huge`,
    '    for k,v in next,tab do print(type(k), k, v) end',
    '    return tab, nil, n, nil',
    'end',
    'local tab,a,b,c = test(4, "call", nil, true)',
    'print(tab["alpha key"],a,b,c)',
    '',
  ].join("\n");
  const dir=mkdtempSync(join(tmpdir(),"luvex-mixed-boundary-")),file=join(dir,"run.luau");
  try{
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      const compile=(content:string)=>{
        writeFileSync(file,content);
        return execFileSync(compiler!,["--binary",...flags,file]);
      };
      const run=(content:string)=>{
        writeFileSync(file,content);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const input=fixture("alpha key");
      const bytes=compile(input);
      const verify=(bc:Uint8Array)=>{
        const p=decodeBytecode(bc,{opcodeEncoding:"official"}).module.prototypes.find(p=>p.debugName==="test")!;
        const alloc=p.instructions.find(i=>i.opcode===Opcode.NEWTABLE)!;
        const physical=mixedTableLastStore(p,alloc);
        return physical&&lineAt(p,physical.pc);
      };
      expect(verify(bytes)).toBe(2);
      expect(verify(compile(fixture("absent key")))).toBeUndefined();
      const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source.indexOf('["omega key"] =')).toBeLessThan(result.source.indexOf('"checkpoint"'));
      expect(result.source.lastIndexOf('["alpha key"] =')).toBeGreaterThan(result.source.indexOf('"checkpoint"'));
      expect(run(result.source)).toBe(run(input));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
