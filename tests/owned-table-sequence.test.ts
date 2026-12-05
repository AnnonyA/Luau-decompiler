import {expect, it} from 'vitest';
import {block, chunk, ident, lit, type Expression, type Statement} from '../src/ast/Ast.ts';
import {inferHumanNames} from '../src/reconstruct/NameInference.ts';

const table = (...values: Expression[]): Expression => ({kind:'table',fields:values.map(value=>({value}))});
const local = (name: string, value: Expression): Statement => ({kind:'local',names:[name],values:[value]});
const answer = (...values: Expression[]): Statement => ({kind:'return',values});
const options=(...names: string[])=>({sourceNames:new Set(names)});

it('folds a closed table chain while preserving separate table allocations in a shared destination',()=>{
  const ast=chunk([
    local('tmp1',table(lit(1))), local('tmp2',table(ident('tmp1'))),
    local('tmp3',table(lit(1))), answer(ident('tmp2'),ident('tmp3')),
  ]);
  const before=structuredClone(ast);
  const transformed=inferHumanNames(ast,options('tmp1','tmp2','tmp3'));
  expect(ast).toEqual(before);
  expect(transformed.body.statements).toEqual([answer(table(table(lit(1))),table(lit(1)))]);
  const result=transformed.body.statements[0]!;
  if(result.kind!=='return' || result.values[0]?.kind!=='table') throw Error('missing table return');
  expect(result.values[0].fields[0]?.value).not.toBe(result.values[1]);
});

it('retains a table captured by a closure after folding unrelated closed builders',()=>{
  const ast=chunk([
    local('tmp1',table(lit(1))), local('tmp2',table(lit(2))),
    local('tmp3',table(lit(3))),
    {kind:'function-decl',name:'getTable',local:true,params:[],isVararg:false,body:block([answer(ident('tmp3'))])},
    answer(ident('tmp1'),ident('tmp2'),ident('getTable'),ident('tmp3')),
  ]);
  const output=inferHumanNames(ast,options('tmp1','tmp2','tmp3')).body.statements;
  expect(output).toHaveLength(3);
  expect(output[0]).toMatchObject({kind:'local',values:[table(lit(3))]});
  expect(output[2]).toMatchObject({kind:'return',values:[table(lit(1)),table(lit(2)),ident('getTable'),{kind:'identifier'}]});
});

it('does not move an initializer across a changed lexical owner',()=>{
  const ast=chunk([
    local('label',lit('first')), local('tmp1',table(ident('label'))),
    local('tmp2',table(lit(2))), local('label',lit('second')),
    answer(ident('tmp1'),ident('tmp2'),ident('label')),
  ]);
  const output=inferHumanNames(ast,options('tmp1','tmp2','label')).body.statements;
  expect(output).toHaveLength(4);
  expect(output[1]).toMatchObject({kind:'local',values:[table(ident('label'))]});
  expect(output[3]).toMatchObject({kind:'return',values:[{kind:'identifier'},table(lit(2)),{kind:'identifier'}]});
});
