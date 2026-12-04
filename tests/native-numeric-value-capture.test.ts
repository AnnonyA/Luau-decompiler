import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';
import {decodeBytecode} from '../src/decode/Decoder.js';
import {nativeUpvalueTypes} from '../src/reconstruct/NativeFormalTypes.js';

const read=(path:string)=>readFileSync(new URL('./fixtures/native-numeric-value-capture/'+path,import.meta.url));

it.each([
  ['entry','O0g1+t1+y1',true],
  ['entry','O0g1',false],
  ['no-ref','O0g1+t1+y1',false],
] as const)('retains the proved numeric CAPTURE VAL without introducing REF (%s %s)',(file,profile,expected)=>{
  const binary=file+'-'+profile+'.luauc', bytes=read(binary);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    read('sha256.txt').toString().split('\n').find(line=>line.endsWith('  '+binary))?.split(' ')[0]);
  const result=decompile(bytes,{opcodeEncoding:'official'});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(/^local captured(?:: number)? = 28$/m.test(result.source)).toBe(expected);
  expect(result.source).not.toContain('captured = nil');
  const vm=process.env.LUVEX_NATIVE_LUAU, compile=process.env.LUVEX_NATIVE_LUAU_COMPILE;
  if(!vm&&!compile)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-typed-numeric-capture-'));
  try {
    const original=join(dir,'original.luau'), output=join(dir,'output.luau');
    writeFileSync(original,read(file+'.luau'));
    writeFileSync(output,result.source);
    if(vm) expect(execFileSync(vm,[output])).toEqual(execFileSync(vm,[original]));
    if(compile&&expected) {
      const slots=(artifact:Uint8Array)=>{
        const {module}=decodeBytecode(artifact,{opcodeEncoding:'official'});
        const fn=module.prototypes.find(proto=>proto.debugName==='setSpeed');
        if(!fn) throw Error('missing setSpeed prototype');
        return Array.from(nativeUpvalueTypes(fn,module.typesVersion)??[]);
      };
      expect(slots(execFileSync(compile,['--binary','-O0','-g1','-t1',output]))).toEqual(slots(bytes));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
