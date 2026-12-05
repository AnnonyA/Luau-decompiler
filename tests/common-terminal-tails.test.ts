import {expect,it} from "vitest";
import {block,ident,type Chunk,type Expression,type Statement} from "../src/ast/Ast.ts";
import {recoverCommonTerminalTails} from "../src/reconstruct/CommonTerminalTails.ts";

const literal = (value: number|null): Expression => ({kind:"literal",value});
const emit = (arg: Expression): Statement => ({kind:"expression-stmt",
  expression:{kind:"call",callee:ident("observe"),args:[arg],open:false}});
const assign = (name: string): Statement => ({kind:"assign",targets:[ident(name)],values:[ident("next")]});
const tail = (name: string, value: Expression): Statement[] => [
  {kind:"local",names:[name],values:[value]},emit(ident(name)),
  {kind:"return",values:[ident(name),literal(null),ident("next")]},
];
function fixture(inside: Expression, outside: Expression, prefix: Statement[] = [assign("first")]): Chunk {
  return {kind:"chunk",body:block([
    {kind:"local",names:["first","second"],values:[literal(1),literal(2)]},
    {kind:"if",test:ident("flag"),consequent:block([...prefix,...tail("inside",inside)]),branches:[]},
    ...tail("outside",outside),
  ])};
}

it("shares a duplicate continuation with alpha-equivalent locals and the same return arity",()=>{
  const source = fixture(ident("first"),ident("first"));
  const result = recoverCommonTerminalTails(source);
  expect(result.body.statements[1]).toMatchObject({consequent:{statements:[assign("first")]}});
  expect(result.body.statements.at(-1)).toEqual(tail("outside",ident("first")).at(-1));
  expect(source.body.statements[1]).not.toEqual(result.body.statements[1]);
});

it("does not merge tails that use different lexical operands",()=>{
  const source = fixture(ident("first"),ident("second"));
  expect(recoverCommonTerminalTails(source)).toBe(source);
});

it("does not expire an arm's live table or substitute a shadowed cell",()=>{
  const source = fixture(ident("second"),ident("second"),[
    {kind:"local",names:["first"],values:[{kind:"table",fields:[]}]},
    emit(ident("first")),
  ]);
  expect(recoverCommonTerminalTails(source)).toBe(source);
});

function ladder(secondValue: Expression, capture=false): Chunk {
  const tmp:Statement={kind:"local",names:["temporary"],values:[{kind:"table",fields:[]}]};
  const prefix = capture ? [
    tmp,emit({kind:"function-expr",params:[],isVararg:false,body:block([{kind:"return",values:[ident("temporary")]}])}),
  ] : [tmp,emit(ident("temporary"))];
  return {kind:"chunk",body:block([
    {kind:"local",names:["first","second"],values:[literal(1),literal(2)]},
    {kind:"if",test:ident("firstFlag"),consequent:block([...prefix,...tail("ownA",ident("first"))]),
      branches:[{test:ident("secondFlag"),body:block([emit(literal(24)),...tail("ownB",secondValue)])}]},
    emit(literal(90)),...tail("outside",ident("first")),
  ])};
}

it("shares a ladder tail without making the otherwise-only fallback unconditional",()=>{
  const source = ladder(ident("first"));
  const result = recoverCommonTerminalTails(source);
  expect(result.body.statements[1]).toMatchObject({kind:"local",names:["temporary"],values:[]});
  expect(result.body.statements[2]).toMatchObject({
    kind:"if",
    consequent:{statements:[{kind:"assign",targets:[ident("temporary")],values:[{kind:"table",fields:[]}]},emit(ident("temporary"))]},
    branches:[{body:{statements:[emit(literal(24))]}}],
    alternate:{statements:[emit(literal(90))]},
  });
  expect(result.body.statements.slice(-3)).toEqual(tail("outside",ident("first")));
  expect(source.body.statements[1]).toMatchObject({kind:"if"});
});

it("keeps ladder tails separate for captured arm-local values or different operands",()=>{
  for(const source of [ladder(ident("second")),ladder(ident("first"),true)])
    expect(recoverCommonTerminalTails(source)).toBe(source);
});

it("recognizes the same suffix after a collapsed early-return guard",()=>{
 const shared=tail("outer",ident("initial"));
 const once=(local:string):Statement=>({kind:"if",test:ident("probe"),branches:[],
   consequent:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("visit"),
     args:[ident(local)],open:false}}])});
 const early=once("initial") as Extract<Statement,{kind:"if"}>;
 const alreadySplit=once("initial");
 const source={kind:"chunk" as const,body:block([
   {kind:"if",test:ident("firstFlag"),consequent:block([
     {kind:"if",test:ident("early"),consequent:block([{kind:"return",values:[]}]),
       branches:[{test:early.test,body:early.consequent}]},
     ...tail("left",ident("initial")),
   ]),branches:[{test:ident("other"),body:block([emit(literal(1)),alreadySplit,...tail("right",ident("initial"))])}]},
   emit(literal(2)),once("initial"),...shared,
 ])};
 const result=recoverCommonTerminalTails(source);
 expect(result.body.statements[0]).toMatchObject({
   kind:"if",consequent:{statements:[{kind:"if",test:ident("early"),branches:[]}]},
   branches:[{body:{statements:[emit(literal(1))]}}],
   alternate:{statements:[emit(literal(2))]},
 });
 expect(result.body.statements[1]).toEqual(once("initial"));
 expect(result.body.statements.slice(-3)).toEqual(shared);
});

it("recovers a joined local when only an initializer differs and the uses are alpha-equivalent",()=>{
  const source = {kind:"chunk" as const,body:block([
    {kind:"if",test:ident("flag"),branches:[],
      consequent:block([...tail("left",ident("whenYes")), {kind:"return",values:[literal(1)]}])},
    ...tail("right",ident("whenNo")), {kind:"return",values:[literal(1)]},
  ])};
  // Replace the early return of the illustrative tail with one additional
  // effect, so each arm has one terminal exit and a three-statement suffix.
  const arm=source.body.statements[0];
  if(arm?.kind!=="if")throw Error("fixture");
  arm.consequent.statements[2]=emit(ident("left"));
  source.body.statements[3]=emit(ident("right"));
  const result=recoverCommonTerminalTails(source);
  expect(result.body.statements[0]).toEqual({kind:"local",names:["right"],values:[]});
  expect(result.body.statements[1]).toMatchObject({
    consequent:{statements:[{kind:"assign",targets:[ident("right")],values:[ident("whenYes")]}]},
    alternate:{statements:[{kind:"assign",targets:[ident("right")],values:[ident("whenNo")]}]},
  });
  expect(result.body.statements.slice(-3)).toEqual([emit(ident("right")),emit(ident("right")),{kind:"return",values:[literal(1)]}]);
});

function duplicateEffect(variant:'same'|'different'|'shadowed'='same'):Chunk {
  const fallback=emit(ident('argument'));
  const prefix:Statement[]=[emit(literal(11)),{kind:'if',test:ident('early'),branches:[],
    consequent:block([{kind:'return',values:[literal(3),literal(null)]}])}];
  if(variant==='shadowed')prefix.unshift({kind:'local',names:['argument'],values:[{kind:'table',fields:[]}]});
  return {kind:'chunk',body:block([
    {kind:'if',test:ident('flag'),branches:[],consequent:block([...prefix,fallback]),
      alternate:block([emit(ident(variant==='different'?'otherArgument':'argument'))])},
    emit(literal(22)),
    {kind:'return',values:[literal(5),literal(null)]},
  ])};
}

it('shares a matched branch effect while preserving earlier returns and continuation',async()=>{
  const pristine=duplicateEffect();
  const patched=recoverCommonTerminalTails(pristine);
  expect(patched.body.statements[0]).toMatchObject({kind:'if',alternate:undefined});
  expect(patched.body.statements[1]).toEqual(emit(ident('argument')));
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const {execFileSync}=await import('node:child_process');
  const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {printLuau}=await import('../src/print/LuauPrinter.js');
  const folder=mkdtempSync(join(tmpdir(),'luvex-common-branch-effect-'));
  try {
    const run=(ast:Chunk)=>{
      const path=join(folder,'witness.luau');
      writeFileSync(path,`local function run(flag,early,argument,observe)\n${printLuau(ast)}\nend
local function observe(x) print("effect",x); return "returns normally" end
for _,pair in {{true,false},{false,false},{true,true}} do
  local r=table.pack(run(pair[1],pair[2],99,observe)); print(r.n,r[1],r[2])
end`);
      return execFileSync(vm,[path],{encoding:'utf8',timeout:5000});
    };
    const expected=run(pristine);
    expect(expected).toBe('effect\t11\neffect\t99\neffect\t22\n2\t5\tnil\neffect\t99\neffect\t22\n2\t5\tnil\neffect\t11\n2\t3\tnil\n');
    expect(run(patched)).toBe(expected);
  }finally{rmSync(folder,{recursive:true,force:true});}
});

it.each(['different','shadowed'] as const)('does not pull a suffix over a different binding or live local: %s',variant=>{
  const ast=duplicateEffect(variant);
  expect(recoverCommonTerminalTails(ast)).toBe(ast);
});

function nestedEffect(other=false):Chunk {
  const predicate=(text:string):Expression=>({kind:'call',callee:ident('predicate'),args:[{kind:'literal',value:text}],open:false});
  return {kind:'chunk',body:block([{
    kind:'if',test:{kind:'binary',op:'and',left:predicate('first'),right:predicate('second')},
    consequent:block([{kind:'if',test:predicate('third'),consequent:block([emit(literal(71))]),branches:[]}]),
    alternate:block([emit(literal(other?72:71))]),branches:[],
  },emit(literal(10))])};
}

it('keeps each short-circuit predicate and the returning failure callback in original order',async()=>{
  const original=nestedEffect(), fixed=recoverCommonTerminalTails(original);
  expect(fixed.body.statements[0]).toMatchObject({kind:'if',alternate:undefined,
    test:{kind:'binary',op:'or',left:{kind:'binary',op:'or'}},
    consequent:{statements:[emit(literal(71))]}});
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const {execFileSync}=await import('node:child_process');
  const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {printLuau}=await import('../src/print/LuauPrinter.js');
  const dir=mkdtempSync(join(tmpdir(),'luvex-nested-guard-effects-'));
  try {
    const run=(ast:Chunk)=>{
      const p=join(dir,'witness.luau');
      writeFileSync(p,`local function run(predicate,observe)
${printLuau(ast)}
end
for _,config in {{first=false},{first=0,second=false},
 {first=0,second="value",third=nil},{first=true,second=0,third="yes"}} do
  run(function(k) print(k);return config[k] end,function(v) print("effect",v);return 42 end)
end`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const trace=run(original);
    expect(trace).toBe('first\neffect\t71\neffect\t10\nfirst\nsecond\neffect\t71\neffect\t10\nfirst\nsecond\nthird\neffect\t10\nfirst\nsecond\nthird\neffect\t71\neffect\t10\n');
    expect(run(fixed)).toBe(trace);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps separate nested effects when their arguments differ',()=>{
  const ast=nestedEffect(true);
  expect(recoverCommonTerminalTails(ast)).toBe(ast);
});

it('joins only an unbroken parent of a newly recovered effect guard',()=>{
  const inner=nestedEffect().body.statements[0]!;
  const parent=(before:Statement[]):Statement=>({kind:'if',test:ident('enabled'),branches:[],consequent:block([...before,inner])});
  const ast:Chunk={kind:'chunk',body:block([parent([])])};
  const r=recoverCommonTerminalTails(ast);
  expect(r.body.statements[0]).toMatchObject({kind:'if',test:{kind:'binary',op:'and',left:ident('enabled'),
    right:{kind:'binary',op:'or'}},consequent:{statements:[emit(literal(71))]}});
  const effect=emit(literal(7));
  const barrier=recoverCommonTerminalTails({kind:'chunk',body:block([parent([effect])])});
  expect(barrier.body.statements[0]).toMatchObject({kind:'if',test:ident('enabled'),consequent:{statements:[effect,
    {kind:'if',test:{kind:'binary',op:'or'}}]}});
});

function sameNativeLoop(mode: 'shared'|'different-pc'|'different-cell'|'capture'|'unknown'): Chunk {
  const work=(index:string, pc:number, operand:string):Statement=>({
    kind:'numeric-for', name:index, start:literal(1), stop:literal(4), body:block([
      {kind:'expression-stmt',expression:{
        kind:'call',callee:ident('observe'),args:[ident(index),ident(operand)],open:false,
        ...(mode==='unknown'?{}:{evaluation:{ownerProtoId:7,pc,operandPcs:[]}}),
      }},
      ...(mode==='capture'?[emit({kind:'function-expr',params:[],isVararg:false,
         body:block([{kind:'return',values:[ident(index)]}])})]:[]),
    ]),
  });
  const fork:Statement={
    kind:'if',test:ident('equalA'),branches:[],
    consequent:block([{kind:'if',test:ident('differentB'),branches:[],
      consequent:block([work('index1',15,'first')])}]),
    alternate:block([work('index2',mode==='different-pc'?16:15,mode==='different-cell'?'second':'first')]),
  };
  return {kind:'chunk',body:block([
    {kind:'local',names:['first','second'],values:[literal(1),literal(2)]},fork,
  ])};
}

it('shares an alpha-equivalent loop reached by the same original guard lanes',()=>{
  const ast=sameNativeLoop('shared');
  expect(recoverCommonTerminalTails(ast).body.statements[1]).toMatchObject({
    kind:'if',alternate:undefined,test:{kind:'binary',op:'or',left:{kind:'unary',op:'not',argument:ident('equalA')},right:ident('differentB')},
    consequent:{statements:[{kind:'numeric-for',name:'index1'}]},
  });
});

it.each(['different-pc','different-cell','capture','unknown'] as const)(
  'retains copies when a complete loop lane lacks native or lexical identity: %s',(mode)=>{
    const ast=sameNativeLoop(mode);
    expect(recoverCommonTerminalTails(ast)).toBe(ast);
  },
);

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'reconstructs the independent short-circuit loop and nil-pack control at %s',async profile=>{
    const {readFileSync}=await import('node:fs');
    const {decompile}=await import('../src/decompile.ts');
    const dir=new URL('./fixtures/same-origin-guard-regions/',import.meta.url);
    const r=decompile(readFileSync(new URL(profile+'.luauc',dir)),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O0')||profile.startsWith('O1')){
      expect(r.source).toMatch(/if .*\("?.*\) or .*\) or .*\) then/);
      expect(r.source.match(/for \w+ = 1, 3 do/g)).toHaveLength(1);
    }
    expect(r.source).toMatch(/return \w+, nil, #\w+/);
  },
);
