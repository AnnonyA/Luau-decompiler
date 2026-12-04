import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {reconstructFunction} from "../src/reconstruct/Reconstructor.js";
import {decompile} from "../src/decompile.js";
import {abc, ad, CaptureType, compile, Opcode, proto} from "./helpers.ts";

function input(readBeforeCall: boolean) {
  const increment = proto({maxStackSize: 2, numUpvalues: 1, debugName: "bump",
    instructions: [
      abc(Opcode.GETUPVAL,0,0,0), ad(Opcode.LOADN,1,10),
      abc(Opcode.ADD,0,0,1), abc(Opcode.SETUPVAL,0,0,0), abc(Opcode.RETURN,0,2,0),
    ]});
  const effect = [
    abc(Opcode.MOVE,3,1,0), abc(Opcode.CALL,3,1,2),
  ];
  const snapshot = [
    abc(Opcode.MOVE,6,0,0), abc(Opcode.MOVE,4,6,0),
  ];
  return compile(proto({maxStackSize: 7, children: [increment], instructions: [
    ad(Opcode.LOADN,0,1), ad(Opcode.NEWCLOSURE,1,0), abc(Opcode.CAPTURE,CaptureType.REF,0,0),
    abc(Opcode.MOVE,2,0,0),
    ...readBeforeCall ? [...snapshot,...effect] : [...effect,...snapshot],
    abc(Opcode.LOADNIL,5,0,0), abc(Opcode.CLOSEUPVALS,0,0,0), abc(Opcode.RETURN,2,5,0),
  ]}));
}

it.each([false,true])("preserves the actual position of a forwarded open-cell read (before=%s)", before => {
  const bytes = input(before);
  const {module} = decodeBytecode(bytes);
  const raw = reconstructFunction(module,module.prototypes[module.mainProtoId]!);
  const protectedCalls = raw.body.statements.filter(s =>
    s.kind === "local" && s.preserveEvaluationOrder &&
    s.values.some(v => v.kind === "call" && v.args.length === 0));
  // Test the ordering proof on the double MOVE itself, even when the full
  // pipeline later proves it can restore one compact return expression.
  expect(protectedCalls).toHaveLength(before ? 0 : 1);
  const result = decompile(bytes);
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(),"luvex-ref-read-order-"));
  try {
    const source = join(dir,"control.luau");
    writeFileSync(source,`
local r = table.pack(assert(loadstring(${JSON.stringify(result.source)}))())
assert(r.n==4 and r[1]==1 and r[2]==11 and r[3]==${before?1:11} and r[4]==nil)
print(r.n,r[1],r[2],r[3],r[4])
`);
    expect(execFileSync(vm, [source], {encoding:"utf8",timeout:5_000}).trim())
      .toBe("4\t1\t11\t"+(before?1:11)+"\tnil");
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
