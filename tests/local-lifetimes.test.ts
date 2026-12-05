import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Statement} from '../src/ast/Ast.ts';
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
