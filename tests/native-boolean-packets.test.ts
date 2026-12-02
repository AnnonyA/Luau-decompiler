import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const program=(authored:boolean,mixed=false,scalar=false)=>[
  'function sink(...) print("old", select("#", ...), ...) end',
  'local mt = { __lt = function(a,b) print("lt",a.id,b.id) return a.id < b.id end,',
  '    __le = function(a,b) print("le",a.id,b.id) return a.id <= b.id end }',
  'local a,b = setmetatable({id=1},mt), setmetatable({id=2},mt)',
  'local function read(label, ...)',
  '    print(label)',
  '    sink = function(...) print("new", select("#", ...), ...) end',
  '    return ...',
  'end',
  ...(scalar?['local sample = {}', 'function sample:probe(...) print("method", select("#", ...)) return nil, "extra", 9 end']:[]),
  ...(authored?[
    'local first = read("A", a, nil) > read("B", b, 2)',
    'local second = read("C", b, nil) >= read("D", a, 5)',
    'local third = read("E", a, nil) < read("F", b, true)',
    mixed?'sink("header", first, nil, second, third, false)':'sink(first, second, third)', 
  ]: [scalar?'sink("header", sample:probe(nil), read("A", a, nil) > read("B", b, 2), read("C", b, nil) ~= read("D", a, 5), (sample:probe(nil, nil)))':mixed?'sink("header", read("A", a, nil) > read("B", b, 2), nil, read("C", b, nil) >= read("D", a, 5), read("E", a, nil) < read("F", b, true), false)':'sink(read("A", a, nil) > read("B", b, 2), read("C", b, nil) >= read("D", a, 5), read("E", a, nil) < read("F", b, true))']),
  '',
].join("\n");

it.skipIf(!compiler||!vm).each([false,true])("restores native boolean packets with interleaved literals %s without moving effects",mixed=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-boolean-packets-")),file=join(dir,"run.luau");
  try{
    for(const opt of [0,1,2]){
      const flags=["-O"+opt,"-g2","--fflags=false"];
      const compile=(source:string)=>{
        writeFileSync(file,source);
        return execFileSync(compiler!,["--binary",...flags,file]);
      };
      const run=(source:string)=>{
        writeFileSync(file,source);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const input=program(false,mixed),negative=program(true,mixed);
      const left=decompile(compile(input),parseQueryOptions(new URLSearchParams()));
      const no=decompile(compile(negative),parseQueryOptions(new URLSearchParams()));
      if(!left.ok||!no.ok)throw Error("decompile failed");
      expect(left.validation).toEqual([]);
      if(opt===0)expect(left.source).toMatch(/\bsink\([^\n]+ > [^\n]+ >= [^\n]+ < /);
      expect(no.source).toMatch(/local first\s*=/);
      expect(run(no.source)).toBe(run(negative));
      const stdout=run(left.source);
      expect(stdout).toBe(run(input));
      expect(stdout).toContain(mixed?"old\t6\theader\tfalse\tnil\ttrue\ttrue\tfalse":"old\t3\tfalse\ttrue\ttrue");
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("folds a fixed adjacent method-call argument and equality with their native argument slots",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-boolean-packets-scalar-")),file=join(dir,"run.luau");
  try{
    const input=program(false,true,true);
    const flags=["-O0","-g2","--fflags=false"];
    writeFileSync(file,input);
    const bytes=execFileSync(compiler!,["--binary",...flags,file]);
    const before=execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source).toMatch(/\bsink\("header", \w+:probe\(nil\), [^\n]+ ~= [^\n]+, \(\w+:probe\(nil, nil\)\)\)/);
    writeFileSync(file,result.source);
    expect(execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000})).toBe(before);
    expect(before).toContain("old\t5\theader\tnil\tfalse\ttrue\tnil");
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("retains eager property and method effects when two arguments reuse a scratch register",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-fixed-arguments-reuse-")),file=join(dir,"run.luau");
  const header=`function sink(...) print("old", select("#", ...), ...) end
local meta = { __index = function(_, key) print("lookup", key) return 2 end }
local left = setmetatable({}, meta)
local right = setmetatable({}, meta)
local method = {}
function method:probe()
    print("method")
    sink = function(...) print("new", select("#", ...), ...) end
    return nil, "open"
end
local function read(label)
    print(label)
    return 2, "open"
end
`;
  const positive=header+'sink("lead", method:probe(), left.key == right.key, read("end") == 2)\n';
  const negative=header+`local seen = left.key
sink("lead", method:probe(), seen == right.key, read("end") == 2)
print("genuine local", seen)
`;
  try{for(const o of [0,1,2])for(const debug of [1,2]){
    const flags=["-O"+o,"-g"+debug,"--fflags=false"];
    const run=(s:string)=>{
      writeFileSync(file,s);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const replay=(s:string)=>{
      writeFileSync(file,s);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const expected=run(s);
      expect(run(result.source)).toBe(expected);
      return {text:result.source,expected};
    };
    const pos=replay(positive),neg=replay(negative);
    expect(pos.expected).toBe("method\nlookup\tkey\nlookup\tkey\nend\nold\t4\tlead\tnil\ttrue\ttrue\n");
    if(o===0&&debug===2)expect(pos.text).toMatch(/\bsink\("lead", \w+:probe\(\), \w+\.key == \w+\.key, /);
    if(o===0&&debug===1){
      // A separate declaration in the recovered prefix may be a real
      // lifetime boundary. Apply the stripped proof only to the packet
      // that has no extra intervening allocation/declaration.
      const direct=replay(positive.replace("local method = {}\n","").replace("method:probe","left:probe").replace("method:probe","left:probe"));
      expect(direct.text).toMatch(/\bsink\("lead", \w+:probe\(\), \w+\.key == \w+\.key, /);
    }
    if(debug===2)expect(neg.text).toMatch(/local seen\s*=/);
    expect(neg.expected).toMatch(/^lookup\tkey\nmethod\n/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("matches a stable source argument without absorbing a captured mutable cell",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-fixed-arguments-stable-")),file=join(dir,"run.luau");
  function program(mutable:boolean){
    return `function sink(...) print("old", select("#", ...), ...) end
local mt = { __index=function(_,k) print("lookup",k) return 3 end }
local l,r = setmetatable({},mt),setmetatable({},mt)
local marker = math.abs(-31)
function l:probe()
    print("method")
    ${mutable?"marker = 41":""}
    sink = function(...) print("new", select("#", ...), ...) end
    return nil, 9
end
sink("lead", marker, l:probe(), l.key == r.key, getmetatable(l) == mt)
print("after",marker)
`;
  }
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(s:string)=>{
      writeFileSync(file,s);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    for(const mutable of [false,true]){
      const source=program(mutable);
      writeFileSync(file,source);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const expected=run(source);
      expect(run(result.source)).toBe(expected);
      expect(expected).toContain("old\t5\tlead\t31\tnil\ttrue\ttrue");
      expect(expected).toContain("after\t"+(mutable?41:31));
      if(o===0&&g===2&&!mutable)expect(result.source).toMatch(/\bsink\("lead", marker, \w+:probe\(\), /);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
