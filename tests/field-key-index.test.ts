import {expect,it} from 'vitest';
import {ident, lit, type Expression, type TableField} from '../src/ast/Ast.ts';
import {FieldKeyIndex, sameFieldKey} from '../src/reconstruct/FieldKeyIndex.ts';

it('indexes the first pairwise match across appended constructor keys',()=> {
 const computed:Expression={kind:'binary',op:'+',left:lit(1),right:lit(2)};
 const entries:TableField[]=[
  {key:lit(0),value:lit(44),list:true},{key:lit(-0),value:lit(1)},
  {name:'parameter',value:lit(1)},{key:lit('parameter'),value:lit(2)},
  {key:ident('parameter'),value:lit(3)},{key:lit(NaN),value:lit(4)},
  {key:lit(false),value:lit(5)},{key:lit(null),value:lit(6)},
  {key:lit(1n),value:lit(5)},{key:lit(1),value:lit(6)},
  {key:computed,value:lit(7)},{value:lit(8)},
  {key:lit(0),value:lit(9)},{key:structuredClone(computed),value:lit(10)},
 ];
 const queries=[...entries,{key:ident('parameter'),value:lit(null)},
  {key:lit(0),value:lit(null)},{key:lit(-0),value:lit(null)},{key:lit(NaN),value:lit(null)},
  {name:'missing',value:lit(null)},{key:structuredClone(computed),value:lit(null)}];
 const index=new FieldKeyIndex(), fields:TableField[]=[];
 for(const entry of entries) {
  for(const query of queries) expect(index.first(fields,query)).toBe(fields.findIndex(f=>sameFieldKey(f,query)));
  fields.push(entry);
 }
 for(const query of queries) expect(index.first(fields,query)).toBe(fields.findIndex(f=>sameFieldKey(f,query)));
});

it('defers mixed key spellings to the original pairwise rule',()=> {
 const query={key:ident('target'),value:lit(0)};
 const fields:TableField[]=[query];
 const index=new FieldKeyIndex();
 expect(index.first(fields,{name:'also',...query})).toBeUndefined();
 expect(index.first(fields,query)).toBe(0);
 fields.push({name:'also',...query});
 expect(index.first(fields,query)).toBeUndefined();
 expect(index.first(fields,{name:'also',value:lit(0)})).toBeUndefined();
});
