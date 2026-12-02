import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Statement,type Expression} from '../src/ast/Ast.ts';
import {recoverFunctionEvidence} from '../src/reconstruct/FunctionEvidence.ts';
import {printLuau} from '../src/print/LuauPrinter.ts';
const call=(name:string,...args:Expression[]):Expression=>({kind:'call',callee:ident(name),args,open:false});
const fn=(body:Statement[],params=['arg']):Statement=>({kind:'function-decl',local:true,name:'transform',params,isVararg:false,body:block(body)});
it('propagates stable caller names and primitive types through a local function',()=>{
 const ast=chunk([{kind:'local',names:['score'],values:[lit(8)]},fn([{kind:'return',values:[ident('arg')]}]),{kind:'return',values:[call('transform',ident('score'))]}]);
 const source=printLuau(recoverFunctionEvidence(ast));
 expect(source).toContain('transform(score2: number): number');
 expect(source).toContain('return score2');
 expect(printLuau(ast)).toContain('transform(arg)');
});
it('does not infer parameters from an incomplete set of calls when the function escapes',()=>{
 const ast=chunk([fn([{kind:'return',values:[ident('arg')]}]),{kind:'expression-stmt',expression:call('transform',lit(8))},{kind:'return',values:[ident('transform')]}]);
 expect(printLuau(recoverFunctionEvidence(ast))).toContain('transform(arg)\n');
});
it('joins conflicting observed primitive inputs instead of choosing one',()=>{
 const ast=chunk([fn([{kind:'return',values:[ident('arg')]}]),{kind:'expression-stmt',expression:call('transform',lit(8))},{kind:'return',values:[call('transform',lit('a'))]}]);
 expect(printLuau(recoverFunctionEvidence(ast))).toContain('arg: number | string');
});
it('does not assign a narrow type to mutable captured parameters',()=>{
 const ast=chunk([fn([{kind:'local',names:['change'],values:[{kind:'function-expr',params:[],isVararg:false,body:block([{kind:'assign',targets:[ident('arg')],values:[lit('changed')]}])}]},{kind:'return',values:[ident('arg'),ident('change')]}]),{kind:'return',values:[call('transform',lit(8))]}]);
 expect(printLuau(recoverFunctionEvidence(ast))).not.toContain('arg: number');
});
it('infers fixed multiple returns but leaves open packs and fallthrough unknown',()=>{
 const ast=chunk([fn([{kind:'return',values:[lit(1),lit(null),lit('x')]}],[]),{kind:'return',values:[call('transform')]}]);
 expect(printLuau(recoverFunctionEvidence(ast))).toContain('(): (number, nil, string)');
 const unknown=chunk([fn([{kind:'if',test:ident('arg'),consequent:block([{kind:'return',values:[lit(1)]}]),branches:[]}]),{kind:'return',values:[call('transform',lit(true))]}]);
 expect(printLuau(recoverFunctionEvidence(unknown))).not.toContain('): number');
});
it('uses method usage as naming evidence without renaming public methods',()=>{
 const ast=chunk([fn([{kind:'expression-stmt',expression:{kind:'method-call',object:ident('arg'),name:'Disconnect',args:[],open:false}},{kind:'return',values:[]}]),{kind:'return',values:[ident('transform')]}]);
 expect(printLuau(recoverFunctionEvidence(ast,{typeAnnotations:'off'}))).toContain('connection:Disconnect()');
});
it('off mode emits no added types and preserves free globals during renaming',()=>{
 const ast=chunk([{kind:'local',names:['score'],values:[lit(8)]},fn([{kind:'return',values:[ident('arg'),ident('score2')]}]),{kind:'return',values:[call('transform',ident('score'))]}]);
 const source=printLuau(recoverFunctionEvidence(ast,{typeAnnotations:'off'}));
 expect(source).toContain('transform(score3)');
 expect(source).toContain('return score3, score2');
});

it('infers an exact boolean signature on the directly exported callable, not a private helper',()=>{
 const cmp:Expression={kind:'binary',op:'==',left:ident('arg'),right:lit(7)};
 const form=()=>fn([{kind:'return',values:[cmp]}]);
 const source=(tail:Expression)=>printLuau(recoverFunctionEvidence(chunk([form(),{kind:'return',values:[tail]}])));
 expect(source(ident('transform'))).toContain('transform(arg): boolean');
 expect(source(call('transform',lit(7)))).not.toContain('): boolean');
 const ast=chunk([form(),{kind:'return',values:[ident('transform')]}]);
 expect(printLuau(recoverFunctionEvidence(ast,{typeAnnotations:'off'}))).not.toContain('): boolean');
});

it('recovers a neutral module table name from its own qualified category metadata without capturing names',()=>{
  const source=(field:string,globals=false,native=false,keyed=false)=>printLuau(recoverFunctionEvidence(chunk([
    {kind:'local',names:['category'],values:[call('enumValues',lit('Lifecycle.Status'),
      {kind:'table',fields:[{value:lit('Active')},{value:lit('Suspended')}]} )]},
    {kind:'local',names:['module'],values:[{kind:'table',fields:[keyed ? {key:lit(field),value:ident('category')} : {name:field,value:ident('category')}]}]},
    {kind:'function-decl',local:false,name:'module.status',params:[],isVararg:false,body:block([
      {kind:'return',values:[globals?ident('Lifecycle'):{kind:'property',object:ident('module'),name:field}]},
    ])},
    {kind:'return',values:[ident('module')]},
  ]),native?{nativeLocalNames:new Set(['module'])}:{}));
  expect(source('Status')).toContain('function Lifecycle.status()');
  expect(source('Status')).toContain('return Lifecycle.Status');
  expect(source('Status')).toContain('return Lifecycle\n');
  expect(source('Status',false,false,true)).toContain('function Lifecycle.status()');
  expect(source('Other')).toContain('function module.status()');
  expect(source('Status',true)).toContain('function module.status()');
  expect(source('Status',false,true)).toContain('function module.status()');
});

it('uses a consistent class label from every direct tostring exit without trusting mixed labels',()=>{
 const expr=(right:string):Expression=>({kind:'if-expr',test:ident('ready'),consequent:lit('Widget<Idle>'),
   branches:[],alternate:{kind:'binary',op:'..',left:lit(right),right:lit('Ready>')}});
 const render=(right:string)=>printLuau(recoverFunctionEvidence(chunk([
   {kind:'local',names:['module'],values:[{kind:'table',fields:[]}]},
   {kind:'function-decl',name:'module:__tostring',local:false,params:[],isVararg:false,
     body:block([{kind:'return',values:[expr(right)]}])},
   {kind:'return',values:[ident('module')]},
 ])));
 expect(render('Widget<')).toContain('function Widget:__tostring()');
 expect(render('Other<')).toContain('function module:__tostring()');
});

it('uses a returned table label only when its factory installs the exported class as metatable',()=>{
 const object:Expression={kind:'table',fields:[]};
 const label:Expression={kind:'function-expr',params:[],isVararg:false,
   body:block([{kind:'return',values:[lit('Widget<Ready>')]}])};
 const render=(meta:string)=>printLuau(recoverFunctionEvidence(chunk([
   {kind:'local',names:['module'],values:[object]},
   {kind:'function-decl',name:'module.new',local:false,params:[],isVararg:false,body:block([
     {kind:'local',names:['value'],values:[object]},
     {kind:'assign',targets:[{kind:'index',table:ident('value'),key:lit('__tostring')}],values:[label]},
     {kind:'expression-stmt',expression:call('setmetatable',ident('value'),ident(meta))},
     {kind:'return',values:[ident('value')]},
   ])},
   {kind:'return',values:[ident('module')]},
 ])));
 expect(render('module')).toContain('function Widget.new()');
 expect(render('different')).toContain('function module.new()');
});
