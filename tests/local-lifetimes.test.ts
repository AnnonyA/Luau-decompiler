import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Expression,type Statement} from '../src/ast/Ast.ts';
import {boundLocalLifetimes} from '../src/reconstruct/LocalLifetimes.ts';
import {analyzeBindings} from '../src/analysis/Bindings.ts';
function many(prefix:Statement[]=[]){return chunk([...prefix,...Array.from({length:220},(_,i)=>[
 {kind:'local',names:['value'+i],values:[{kind:'call',callee:ident('effect'),args:[lit(i)],open:false}]} as Statement,
 {kind:'expression-stmt',expression:{kind:'call',callee:ident('observe'),args:[ident('value'+i)],open:false}} as Statement,
]).flat()]);}
it('ends temporary scopes after their final use without losing effect order',()=>{
 const original=many();const result=boundLocalLifetimes(original);
 expect(result.body.statements.filter(s=>s.kind==='do')).toHaveLength(219); // the final lifetime needs no additional scope
 expect(result.body.statements.flatMap(s=>s.kind==='do'?s.body.statements:[s])).toEqual(original.body.statements);
 expect([...analyzeBindings(result.body).globals].sort()).toEqual(['effect','observe']);
});
it('keeps a cell visible through nested closures, later writes, and dependent locals',()=>{
 const input=many([{kind:'local',names:['state'],values:[lit(0)]}]);
 input.body.statements.push({kind:'function-decl',local:true,name:'reader',params:[],isVararg:false,body:block([{kind:'return',values:[ident('state')]}])},
 {kind:'assign',targets:[ident('state')],values:[lit(4)]},{kind:'return',values:[ident('reader')]});
 const result=boundLocalLifetimes(input),binding=analyzeBindings(result.body).bindings.find(b=>b.name==='state')!;
 expect(binding.scope).toBe(result.body);expect(binding.captured).toBe(true);expect(binding.writes).toHaveLength(1);
 expect(result.body.statements.filter(s=>s.kind==='do')).toHaveLength(220); // the returned reader stays in the final lexical region
 expect([...analyzeBindings(result.body).globals].sort()).toEqual(['effect','observe']);
});
it('does not hide a repeat-body local from its until condition',()=>{
 const body=many().body;body.statements.push({kind:'local',names:['done'],values:[lit(true)]});
 const input=chunk([{kind:'repeat',body,test:ident('done')}]);
 const result=boundLocalLifetimes(input);
 expect(analyzeBindings(result.body).globals.has('done')).toBe(false);
});
it('commits large constructors before their field snapshots exhaust local registers',async()=>{
 const {readFileSync}=await import('node:fs');const {decompile}=await import('../src/decompile.ts');
 const result=decompile(readFileSync(new URL('./fixtures/object-optimized/bounded-constructor-lifetimes-O1.luauc',import.meta.url)),{opcodeEncoding:'official'});
 expect(result.ok).toBe(true);if(!result.ok)throw Error(result.error);
 expect(result.validation).toEqual([]);
 expect(result.ast.body.statements.some(s=>s.kind==='do')).toBe(true);
 const top=analyzeBindings(result.ast.body).bindings.filter(b=>b.scope===result.ast.body);
 expect(top.length).toBeLessThan(128);
});
it('folds an ordered, single-use argument chain without retaining hundreds of locals',()=>{
 const input=chunk([
  {kind:'local',names:['sink'],values:[ident('observe')]},
  ...Array.from({length:130},(_,i)=>({kind:'local',names:['v'+i],values:[{kind:'call',callee:ident('effect'),args:[lit(i)],open:false}]} as Statement)),
  {kind:'expression-stmt',expression:{kind:'call',callee:ident('sink'),args:Array.from({length:130},(_,i)=>ident('v'+i)),open:false}},
 ]);
 const output=boundLocalLifetimes(input);
 expect(analyzeBindings(output.body).bindings).toHaveLength(0);
 const call=output.body.statements.at(-1)!;
 if(call.kind!=='expression-stmt'||call.expression.kind!=='call')throw Error('missing sink');
 expect(call.expression.args).toHaveLength(130);
 expect(call.expression.args.at(-1)?.kind).toBe('paren'); // fixed result, even in the final argument
});
it.each(['global','effectful-prefix','mutable-callee'])('keeps argument timing when the %s is observable',mode=>{
 const input=chunk([
  ...(mode==='global'?[]:[{kind:'local',names:['sink'],values:[ident('observe')]} as Statement]),
  ...Array.from({length:130},(_,i)=>({kind:'local',names:['v'+i],values:[{kind:'call',callee:ident('effect'),args:[lit(i)],open:false}]} as Statement)),
  {kind:'expression-stmt',expression:{kind:'call',callee:ident(mode==='global'?'observe':'sink'),args:[
   ...(mode==='effectful-prefix'?[{kind:'call',callee:ident('prefix'),args:[],open:false} as const]:[]),
   ...Array.from({length:130},(_,i)=>ident('v'+i))],open:false}},
  ...(mode==='mutable-callee'?[{kind:'assign',targets:[ident('sink')],values:[ident('replacement')]} as Statement]:[]),
 ]);
 const output=boundLocalLifetimes(input);
 expect(analyzeBindings(output.body).bindings.length).toBeGreaterThanOrEqual(130);
});
it('does not retain a terminal callee alias when compaction is mandatory',()=>{
 const callee:Statement={kind:'local',names:['factory'],values:[ident('loadFactory')],
  definition:{prototypeId:0,pc:0,register:0,debugName:'factory'}};
 const tail:Statement={kind:'return',values:[{kind:'call',callee:ident('factory'),args:[],open:false}]};
 const simple=boundLocalLifetimes(chunk([callee,tail]));
 expect(simple.body.statements).toEqual([callee,tail]);
 const pressure=boundLocalLifetimes(chunk([...many().body.statements,callee,tail]),{foldSingleUseTemps:false});
 expect(analyzeBindings(pressure.body).bindings.some(binding=>binding.name==='factory')).toBe(false);
 expect(pressure.body.statements.at(-1)).toEqual({kind:'return',values:[{kind:'call',callee:ident('loadFactory'),args:[],open:false}]});
});

it.each(['immutable','write','shadow','capture'] as const)('compacts a closed alias only when its owner is %s', mode=>{
 const input=many([
  {kind:'local',names:['owner'],values:[{kind:'call',callee:ident('create'),args:[],open:false}]},
  {kind:'local',names:['snapshot'],values:[ident('owner')]},
 ]);
 const stmts=input.body.statements;
 if(mode==='write') stmts.push({kind:'assign',targets:[ident('owner')],values:[{kind:'call',callee:ident('change'),args:[],open:false}]});
 if(mode==='shadow') stmts.push({kind:'local',names:['owner'],values:[{kind:'call',callee:ident('change'),args:[],open:false}]});
 if(mode==='capture') stmts.push({kind:'function-decl',name:'reader',local:true,params:[],isVararg:false,
  body:block([{kind:'return',values:[ident('snapshot')]}])});
 stmts.push({kind:'return',values:[ident(mode==='capture'?'reader':'snapshot'),lit(null)]});
 const output=boundLocalLifetimes(input,{foldSingleUseTemps:false});
 const bindings=analyzeBindings(output.body).bindings;
 const alias=bindings.find(b=>b.name==='snapshot');
 if(mode==='immutable'){
  expect(alias).toBeUndefined();
  expect(output.body.statements.at(-1)).toEqual({kind:'return',values:[ident('owner'),lit(null)]});
 }else{
  expect(alias).toBeDefined();
  expect(alias?.reads).toHaveLength(1);
 }
});

it('builds a large list from private literal rows without keeping one register per row',async()=>{
 const row=(i:number):Expression=>({kind:'table',fields:[{value:lit(i)},{value:lit(null)},{value:lit(i+1)}]});
 const rows=Array.from({length:215},(_,i):Statement=>({kind:'local',names:[`r${i}`],values:[row(i)]}));
 const values:Expression={kind:'table',fields:rows.map((_,i)=>({value:ident(`r${i}`)}))};
 const output=boundLocalLifetimes(chunk([
  ...rows,{kind:'local',names:['rows'],values:[values]},
  {kind:'expression-stmt',expression:{kind:'call',callee:ident('print'),args:[
   {kind:'unary',op:'#',argument:ident('rows')},
   {kind:'index',table:{kind:'index',table:ident('rows'),key:lit(215)},key:lit(3)},
  ],open:false}},
 ]),{foldSingleUseTemps:false});
 expect(analyzeBindings(output.body).bindings.map(b=>b.name)).toEqual(['rows']);
 expect(output.body.statements[0]).toMatchObject({kind:'local',values:[{kind:'table',fields:rows.map((_,i)=>({value:row(i)}))}]});
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(vm) {
  const {printLuau}=await import('../src/print/LuauPrinter.ts');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-private-rows-');
  try{
   const file=dir+'/rows.luau';writeFileSync(file,printLuau(output));
   expect(execFileSync(vm,[file],{encoding:'utf8'}).trim()).toBe('215\t215');
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it('keeps effectful rows and rows shared between list slots',()=>{
 const effect:Expression={kind:'call',callee:ident('fetch'),args:[],open:false};
 const output=boundLocalLifetimes(many([
  {kind:'local',names:['effectful'],values:[{kind:'table',fields:[{value:effect}]}]},
  {kind:'local',names:['shared'],values:[{kind:'table',fields:[{value:lit(1)}]}]},
  {kind:'local',names:['rows'],values:[{kind:'table',fields:['effectful','shared','shared'].map(name=>({value:ident(name)}))}]},
 ]),{foldSingleUseTemps:false});
 expect(analyzeBindings(output.body).bindings.filter(b=>['shared','effectful'].includes(b.name)).map(b=>b.reads.length)).toEqual([1,2]);
});

it.each([false,true])('reuses only expired constructor slots without moving a lookup (captured=%s)',async captured=>{
 const lookup=(i:number):Expression=>({kind:'index',table:ident('object'),key:lit(i)});
 const src:Statement[]=[
  {kind:'local',names:['field0'],values:[lookup(0)]},
  ...(captured?[{kind:'function-decl',local:true,name:'readFirst',params:[],isVararg:false,
   body:block([{kind:'return',values:[ident('field0')]}])} as Statement]:[]),
 ];
 for(let i=0;i<108;i++){
  if(i)src.push({kind:'local',names:[`field${i}`],values:[lookup(i)]});
  src.push(
   {kind:'local',names:[`list${i}`],values:[{kind:'table',fields:[{value:lit(i)},{value:lit(null)},{value:ident(`field${i}`)}]}]},
   {kind:'expression-stmt',expression:{kind:'call',callee:ident('observe'),args:[ident(`list${i}`)],open:false}},
  );
 }
 if(captured)src.push({kind:'expression-stmt',expression:{kind:'call',callee:ident('print'),
  args:[{kind:'call',callee:ident('readFirst'),args:[],open:false}],open:false}});
 const output=boundLocalLifetimes(chunk(src),{foldSingleUseTemps:false});
 const bindings=analyzeBindings(output.body).bindings;
 expect(bindings.length).toBeLessThan(8);
 if(captured) {
  const protectedBinding=bindings.find(b=>b.name==='field0')!;
  expect(protectedBinding.captured).toBe(true);
  expect(protectedBinding.writes).toHaveLength(0);
 }
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(vm){
  const {printLuau}=await import('../src/print/LuauPrinter.ts');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-reuse-staging-');
  try {
   const file=dir+'/staging.luau';
   writeFileSync(file,`local object = setmetatable({}, {__index = function(_, k) print("read", k) return k * 2 end})\nlocal function observe(row) print(row[1], row[2], row[3]) end\n`+printLuau(output));
   const expected=Array.from({length:108},(_,i)=>`read\t${i}\n${i}\tnil\t${2*i}\n`).join('')+(captured?'0\n':'');
   expect(execFileSync(vm,[file],{encoding:'utf8'})).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it('replaces a literal row at the proved field without editing a shared identifier under a shadow',()=>{
 const id=ident('staged0'), row=(i:number):Expression=>({kind:'table',fields:[{value:lit(i)}]});
 const rows=Array.from({length:215},(_,i):Statement=>({kind:'local',names:[`staged${i}`],values:[row(i)]}));
 const shadow:Statement={kind:'function-decl',local:true,name:'observeShadow',params:['staged0'],isVararg:false,
  body:block([{kind:'return',values:[id]}])};
 const values:Expression={kind:'table',fields:rows.map((_,i)=>({value:i===0?id:ident(`staged${i}`)}))};
 const output=boundLocalLifetimes(chunk([...rows,shadow,{kind:'local',names:['rows'],values:[values]},
  {kind:'return',values:[ident('rows')]}]));
 const bindings=analyzeBindings(output.body).bindings;
 expect(bindings.filter(b=>b.name==='staged0').map(b=>b.reads.length)).toEqual([1]);
 const declaration=bindings.find(b=>b.name==='rows')!.declaration;
 expect(declaration).toMatchObject({kind:'local',values:[{kind:'table',fields:rows.map((_,i)=>({value:row(i)}))}]});
});

it.each([false,true])('releases adjacent immutable callee copies with unrelated shadows (oversized: %s)',oversized=>{
 const read=ident('alias0');
 const source:Statement={kind:'function-decl',local:true,name:'frozenCallee',params:[],isVararg:false,
  body:block([{kind:'return',values:[lit(1)]}])};
 const shadow:Statement={kind:'function-decl',local:true,name:'shadow',params:['alias0','frozenCallee'],isVararg:false,
  body:block([{kind:'return',values:[read,ident('frozenCallee')]}])};
 const pairs=Array.from({length:200},(_,i):Statement[]=>[
  {kind:'local',names:[`alias${i}`],values:[ident('frozenCallee')]},
  {kind:'local',names:[`field${i}`],values:[{kind:'index',table:ident('object'),
   key:{kind:'call',callee:i===0?read:ident(`alias${i}`),args:[],open:false}}]},
 ]).flat();
 const field={value:lit(0)};
 const pad:Statement={kind:'local',names:['padding'],values:[{kind:'table',fields:Array(oversized?250_010:1).fill(field)}]};
 const negative:Statement[]=[
  {kind:'local',names:['mutable'],values:[ident('original')]},
  {kind:'local',names:['saved'],values:[ident('mutable')]},
  {kind:'assign',targets:[ident('mutable')],values:[ident('replacement')]},
  {kind:'local',names:['fromSaved'],values:[{kind:'index',table:ident('object'),key:ident('saved')}]},
  {kind:'local',names:['fromMutable'],values:[{kind:'index',table:ident('object'),key:ident('mutable')}]},
  // Even an immediately consumed snapshot must survive when the owner
  // is written by a callback that can run before the actual read.
  {kind:'local',names:['savedAgain'],values:[ident('mutable')]},
  {kind:'local',names:['fromAgain'],values:[{kind:'index',table:{kind:'call',callee:ident('trigger'),args:[],open:false},key:ident('savedAgain')}]},
  {kind:'function-decl',local:true,name:'mutate',params:[],isVararg:false,
   body:block([{kind:'assign',targets:[ident('mutable')],values:[ident('other')]}])},
 ];
 const output=boundLocalLifetimes(chunk([source,shadow,...pairs,...negative,pad,
  {kind:'return',values:[ident('shadow'),ident('field0'),ident('padding'),ident('fromSaved'),ident('fromMutable'),ident('fromAgain'),ident('mutate')]}]));
 const {bindings}=analyzeBindings(output.body);
 const actual=bindings.filter(b=>b.name==='alias0');
 expect(actual).toHaveLength(oversized?1:2);
 expect(actual[0]!.declaration).toMatchObject({kind:'function-decl',name:'shadow'});
 expect(actual[0]!.reads).toHaveLength(1);
 const owners=bindings.filter(b=>b.name==='frozenCallee');
 expect(owners.map(b=>b.reads.length)).toEqual([200,1]);
 expect(bindings.some(b=>b.name==='alias1')).toBe(false);
 expect(bindings.find(b=>b.name==='saved')?.reads).toHaveLength(1);
 expect(bindings.find(b=>b.name==='savedAgain')?.reads).toHaveLength(1);
},15000);

it('keeps absent slots when editing a sparse constructor by position',()=>{
 const rows=Array.from({length:215},(_,i):Statement=>({kind:'local',names:[`row${i}`],
  values:[{kind:'table',fields:[{value:lit(i)}]}]}));
 const fields=rows.map((_,i)=>({value:ident(`row${i}`)}));
 fields.length++;
 const output=boundLocalLifetimes(chunk([...rows,
  {kind:'local',names:['rows'],values:[{kind:'table',fields}]},
  {kind:'return',values:[ident('rows')]}]));
 const binding=analyzeBindings(output.body).bindings.find(b=>b.name==='rows')!;
 const definition=binding.declaration;
 if(definition.kind!=='local'||definition.values[0]?.kind!=='table')throw Error('missing table');
 const outputFields=definition.values[0].fields;
 expect(outputFields).toHaveLength(216);
 expect(215 in outputFields).toBe(false);
 expect(outputFields[214]?.value).toMatchObject({kind:'table',fields:[{value:lit(214)}]});
});

it('frees short lookup prefixes while preserving the order of effectful table fields',async()=>{
 const count=110;
 const statements=Array.from({length:count},(_,i):Statement[]=>[
  {kind:'local',names:[`value${i}`],values:[{kind:'index',table:ident('object'),key:lit(i)}]},
  {kind:'local',names:[`callback${i}`],values:[{kind:'index',table:ident('callbacks'),key:lit(i)}]},
  {kind:'local',names:[`field${i}`],values:[{kind:'index',table:ident(`value${i}`),
   key:{kind:'call',callee:ident(`callback${i}`),args:[],open:false}}]},
 ]).flat();
 statements.push({kind:'return',values:[{kind:'table',fields:Array.from({length:count},(_,i)=>({value:ident(`field${i}`)}))}]});
 const output=boundLocalLifetimes(chunk(statements),{foldSingleUseTemps:false});
 expect(analyzeBindings(output.body).bindings.length).toBeLessThan(190);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(vm){
  const {printLuau}=await import('../src/print/LuauPrinter.ts');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-lookup-prefix-');
  try{
   const file=dir+'/staging.luau';
   writeFileSync(file,`local object = setmetatable({}, {__index = function(_, k)
 print("base", k)
 return setmetatable({}, {__index = function(_, j) print("value", k, j) return j*2 end})
end})
local callbacks = setmetatable({}, {__index = function(_, k)
 print("callee", k)
 return function() print("invoke", k) return k + 1, nil, 100 end
end})
local function run()
`+printLuau(output)+`
end
local r=run()
print(#r,r[1],r[${count}])
`);
   const expected=Array.from({length:count},(_,i)=>`base\t${i}\ncallee\t${i}\ninvoke\t${i}\nvalue\t${i}\t${i+1}\n`).join('')+`${count}\t2\t${2*count}\n`;
   expect(execFileSync(vm,[file],{encoding:'utf8'})).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it.each([false,true])('only drops a forward-cell copy after its single initialization (later store=%s)', later=>{
 const store:Statement={kind:'assign',targets:[ident('owner')],values:[ident('replacement')]};
 const initial:Statement={kind:'local',names:['owner'],values:later?[ident('initial')]:[]};
 const alias:Statement={kind:'local',names:['saved'],values:[ident('owner')]};
 const sink:Statement={kind:'local',names:['observed'],values:[{kind:'index',table:ident('object'),
  key:{kind:'call',callee:ident('saved'),args:[],open:false}}]};
 const prefix=later?[initial,alias,store,sink]:[initial,store,alias,sink];
 const output=boundLocalLifetimes(many(prefix),{foldSingleUseTemps:false});
 const bindings=analyzeBindings(output.body).bindings;
 expect(bindings.some(b=>b.name==='saved')).toBe(later);
 const observed=bindings.find(b=>b.name==='observed')?.declaration;
 expect(observed).toMatchObject({kind:'local',values:[{kind:'index',
  key:{kind:'call',callee:{kind:'identifier',name:later?'saved':'owner'}}}]});
});

it('uses statement-local snapshot rewrites after the global identity budget is exhausted',()=>{
 const count=215;
 const body=Array.from({length:count},(_,i):Statement[]=>[
  {kind:'local',names:[`field${i}`],values:[{kind:'index',table:ident('object'),key:lit(i)}]},
  ...(i===0?[{kind:'function-decl',local:true,name:'readFirst',params:[],isVararg:false,
     body:block([{kind:'return',values:[ident('field0')]}])} as Statement]:[]),
  {kind:'expression-stmt',expression:{kind:'call',callee:ident('observe'),args:[ident(`field${i}`)],open:false}},
 ]).flat();
 const pad={value:lit(0)};
 body.push({kind:'return',values:[ident('readFirst'),{kind:'table',fields:Array(250_010).fill(pad)}]});
 const output=boundLocalLifetimes(chunk(body),{foldSingleUseTemps:false});
 const bindings=analyzeBindings(output.body).bindings;
 expect(bindings.length).toBeLessThan(8);
 const held=bindings.find(b=>b.name==='field0')!;
 expect(held.captured).toBe(true);
 expect(held.writes).toHaveLength(0);
 const loads:unknown[]=[];
 const collect=(statements:Statement[])=>{
  for(const s of statements){
   if(s.kind==='do')collect(s.body.statements);
   if(s.kind==='assign'||s.kind==='local')
    for(const value of s.values)if(value.kind==='index'&&value.key.kind==='literal')loads.push(value.key.value);
  }
 };
 collect(output.body.statements);
 expect(loads).toEqual(Array.from({length:count},(_,i)=>i));
},15000);

it('reuses expired enclosing slots without touching a live prefix or its nested shadows',()=>{
 const observe=(name:string):Statement=>({kind:'expression-stmt',expression:{
  kind:'call',callee:ident('observe'),args:[ident(name)],open:false}});
 const count=188, prefix=Array.from({length:8},(_,i)=>`prefix${i}`);
 const locals=(names:string[]):Statement[]=>names.map((name,i)=>({
  kind:'local',names:[name],values:[{kind:'index',table:ident('object'),key:lit(i)}],
 }));
 const early:Statement={kind:'do',body:block(prefix.map(observe))};
 const later:Statement={kind:'do',body:block([
  {kind:'local',names:['prefix6'],values:[ident('shadowValue')]},
  observe('prefix6'),observe('prefix7'),
 ])};
 const fields=Array.from({length:count},(_,i)=>`field${i}`);
 const pad={value:lit(0)};
 const output=boundLocalLifetimes(chunk([
  ...locals(prefix),early,...locals(fields),later,
  {kind:'return',values:[{kind:'table',fields:fields.map(name=>({value:ident(name)}))},
   {kind:'table',fields:Array(250_010).fill(pad)}]},
 ]),{foldSingleUseTemps:false});
 const {bindings}=analyzeBindings(output.body);
 const root=bindings.filter(b=>b.scope===output.body);
 expect(root.length).toBeLessThanOrEqual(190);
 expect(root.find(b=>b.name==='prefix6')?.writes.length).toBe(1);
 expect(root.find(b=>b.name==='prefix7')?.writes.length).toBe(0);
 const shadow=bindings.find(b=>b.scope!==output.body&&b.name==='prefix6');
 expect(shadow?.reads.length).toBe(1);
 expect(shadow?.writes.length).toBe(0);
},15000);

it('reuses short-lived ordered call results after every read, preserving captures and single-result arity',async()=>{
 const count=110;
 const src:Statement[]=[
  {kind:'local',names:['value0'],values:[lit(0)]},
  {kind:'local',names:['value1'],values:[lit(0)]},
 ];
 for(let i=0;i<count;i++){
  const base=2*i+2;
  src.push({kind:'local',names:[`value${base}`],values:[{kind:'index',table:ident('object'),key:lit(i)}]},
   {kind:'local',names:[`value${base+1}`],values:[{kind:'call',callee:ident('gate'),
    args:[ident(`value${base}`),ident(`value${base-1}`),ident(i===0?'value0':`value${base-3}`)],open:false}]});
  if(i===0)src.push({kind:'function-decl',local:true,name:'readFirst',params:[],isVararg:false,
   body:block([{kind:'return',values:[ident('value3')]}])});
 }
 src.push({kind:'return',values:[ident(`value${2*count+1}`),ident('readFirst')]});
 const output=boundLocalLifetimes(chunk(src),{foldSingleUseTemps:false});
 const bindings=analyzeBindings(output.body).bindings;
 expect(bindings.length).toBeLessThan(16);
 const held=bindings.find(b=>b.name==='value3')!;
 expect(held.captured).toBe(true);
 expect(held.writes).toHaveLength(0);
 if(process.env.LUVEX_NATIVE_LUAU){
  const {printLuau}=await import('../src/print/LuauPrinter.ts');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-call-series-');
  try{
   const file=dir+'/series.luau';
   writeFileSync(file,`local object=setmetatable({}, {__index=function(_, k) print("read", k) return k+1 end})
local function gate(a,b,c) print("call", a,b,c) return (a+b+c)%1009, nil, 42 end
local function run()
`+printLuau(output)+`
end
local last, first = run()
print(last, first())
`);
   let previous=0, older=0, expected='';
   for(let i=0;i<count;i++){
    expected+=`read\t${i}\ncall\t${i+1}\t${previous}\t${older}\n`;
    [older,previous]=[previous,(i+1+previous+older)%1009];
   }
   expected+=`${previous}\t1\n`;
   expect(execFileSync(process.env.LUVEX_NATIVE_LUAU,[file],{encoding:'utf8'})).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it('stages private rows of a wide constructor without moving effectful reads or leaking the store',async()=>{
 const count=405;
 const rows=Array.from({length:count},(_,i):Statement=>({
  kind:'local',names:[`list${i}`],values:[{kind:'table',fields:[
   {value:lit(i)},
   {value:{kind:'index',table:ident('object'),key:lit(i)}},
  ]}],
 }));
 const retained:Statement={kind:'function-decl',local:true,name:'readFirst',params:[],isVararg:false,
  body:block([{kind:'return',values:[ident('list0')]}])};
 const result=boundLocalLifetimes(chunk([
  // Guard against capturing an existing spelling used elsewhere in the frame.
  {kind:'local',names:['luvexRows'],values:[ident('marker')]},...rows,retained,
  {kind:'local',names:['rows'],values:[{kind:'table',fields:rows.map((_,i)=>({value:ident(`list${i}`)}))}]},
  {kind:'expression-stmt',expression:{kind:'call',callee:ident('assert'),args:[{kind:'binary',op:'==',left:ident('rows'),right:ident('rows')}],open:false}},
  {kind:'return',values:[ident('rows'),ident('readFirst'),ident('luvexRows')]},
 ]),{foldSingleUseTemps:false});
 const {bindings,globals}=analyzeBindings(result.body);
 expect(globals.has('list1')).toBe(false);
 expect(bindings.find(b=>b.name==='list0')?.captured).toBe(true);
 expect(bindings.find(b=>b.name==='list1')).toBeUndefined();
 expect(bindings.find(b=>b.name==='luvexRows_')?.reads).toHaveLength((count-1)*2);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(vm){
  const {printLuau}=await import('../src/print/LuauPrinter.ts');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {execFileSync}=await import('node:child_process');
  const dir=mkdtempSync('/tmp/luvex-stage-private-rows-');
  try{
   const file=dir+'/rows.luau';
   writeFileSync(file,`local marker=77
local seen=0
local object=setmetatable({}, {__index=function(_, key)
  assert(key==seen)
  seen+=1
  return if key==7 then nil else key+1
end})
local function build()
`+printLuau(result)+`
end
local rows, getFirst, original=build()
print(#rows, seen, rows[8][2], rows[405][2], rows[1]==getFirst(), original)
`);
   expect(execFileSync(vm,[file],{encoding:'utf8'}).trim()).toBe('405\t405\tnil\t405\ttrue\t77');
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it('reuses only completed scalar slots under lexical pressure',async()=>{
 const call=(name:string,args:Expression[]=[],open=false):Expression=>({kind:'call',callee:ident(name),args,open});
 const effect=(name:string,args:Expression[]):Statement=>({kind:'expression-stmt',expression:call(name,args)});
 const local=(name:string,value:Expression):Statement=>({kind:'local',names:[name],values:[value]});
 const stmts:Statement[]=[
  local('held',call('seed')),
  {kind:'function-decl',local:true,name:'preserve',params:[],isVararg:false,
   body:block([{kind:'return',values:[ident('held')]}])},
  local('slot0',call('produce',[lit(0)],true)),
 ];
 for(let i=1;i<=215;i++){
  stmts.push(effect('mark',[lit(i)]),local('slot'+i,call('produce',[lit(i),ident('slot'+(i-1))],true)));
 }
 stmts.push({kind:'assign',targets:[ident('held')],values:[lit('updated')]},
  {kind:'return',values:[ident('slot215'),lit(null),call('preserve')]});
 const out=boundLocalLifetimes(chunk(stmts),{foldSingleUseTemps:false});
 const {bindings}=analyzeBindings(out.body);
 expect(bindings.filter(b=>/^luvexValue/.test(b.name))).toHaveLength(2);
 expect(bindings.find(b=>b.name==='held')).toMatchObject({captured:true});
 expect(bindings.some(b=>b.name==='slot100')).toBe(false);
 const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
 const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
 const {execFileSync}=await import('node:child_process');
 const {printLuau}=await import('../src/print/LuauPrinter.ts');
 const dir=mkdtempSync('/tmp/luvex-slot-reuse-');
 try{
  const path=dir+'/probe.luau';
  writeFileSync(path,`
local seen, last = 0, -1
local function seed() return "initial" end
local function mark(i) assert(i == last + 1); seen = i end
local function produce(i, prev)
    assert(i == seen)
    if i > 0 then assert(prev == (i - 1) * 2) end
    last = i
    return i * 2, "discard"
end
local a, b, c = (function()
${printLuau(out)}
end)()
print(a, b, c, seen)
`);
  expect(execFileSync(vm,[path],{encoding:'utf8',timeout:5000})).toBe('430\tnil\tupdated\t215\n');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('spills only proven first-result locals when scalar slots exceed the ceiling',async()=>{
 const call=(name:string,args:Expression[]):Expression=>({kind:'call',callee:ident(name),args,open:true});
 const effect=(name:string,args:Expression[]):Statement=>({kind:'expression-stmt',expression:call(name,args)});
 const local=(name:string,value:Expression):Statement=>({kind:'local',names:[name],values:[value]});
 const stmts:Statement[]=[];
 for(let i=1;i<=216;i++)stmts.push(local('long'+i,call('produce',[lit(i)])));
 for(let group=0;group<2;group++){
  for(let i=1;i<=40;i++)stmts.push(local('thin'+group+'_'+i,call('produce',[lit(-i)])));
  for(let i=0;i<130;i++)stmts.push(effect('tick',[]));
  for(let i=1;i<=40;i++)stmts.push(effect('checkShort',[lit(-i),ident('thin'+group+'_'+i)]));
 }
 for(let i=1;i<=216;i++)stmts.push(effect('checkLong',[lit(i),ident('long'+i)]));
 stmts.push({kind:'return',values:[ident('long215'),ident('long216'),lit(null)]});
 const result=boundLocalLifetimes(chunk(stmts),{foldSingleUseTemps:false});
 expect(analyzeBindings(result.body).bindings.filter(b=>b.name.startsWith('luvexScratch'))).toHaveLength(1);
 const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
 const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
 const {execFileSync}=await import('node:child_process');
 const {printLuau}=await import('../src/print/LuauPrinter.ts');
 const dir=mkdtempSync('/tmp/luvex-private-slot-');
 try{
  const file=dir+'/test.luau';
  writeFileSync(file,`
local last, reads, shorts, ticks = 0, 0, 0, 0
local function produce(i)
 if i > 0 then assert(i == last + 1); last = i
 else assert(last == 216 and i == -(shorts % 40 + 1)); shorts += 1 end
 if i % 2 == 0 then return nil, "second" end
 return i, "second"
end
local function check(i, v, ...)
 assert(select("#", ...) == 0)
 if i % 2 == 0 then assert(v == nil) else assert(v == i) end
end
local function tick() ticks += 1 end
local function checkShort(i, v, ...) check(i, v, ...); assert(ticks == (shorts / 40) * 130) end
local function checkLong(i, v, ...) check(i, v, ...); reads += 1 end
local function fixture()
`+printLuau(result)+`
end
local result = table.pack(fixture())
assert(result.n == 3 and result[1] == 215 and result[2] == nil and result[3] == nil)
print(last,reads,shorts,ticks)
`);
  expect(execFileSync(vm,[file],{encoding:'utf8'}).trim()).toBe('216\t216\t80\t260');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
