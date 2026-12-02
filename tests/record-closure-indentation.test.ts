import {expect,it} from 'vitest';
import {block,chunk,ident,lit,type Expression} from '../src/ast/Ast.js';
import {printLuau} from '../src/print/LuauPrinter.js';

it('indents a nested constructor field body and end at the field depth',()=>{
  const value:Expression={kind:'table',fields:[
    {name:'outer',value:{kind:'table',fields:[
      {name:'read',value:{kind:'function-expr',debugName:'read',params:['key'],isVararg:false,
        body:block([{kind:'return',values:[ident('key'),lit(null)]}])}},
      {name:'empty',value:{kind:'function-expr',debugName:'empty',params:[],isVararg:false,body:block()}},
    ]}},
  ]};
  expect(printLuau(chunk([{kind:'local',names:['record'],values:[value]}]),{indent:2})).toBe(
    'local record = {\n  outer = {\n    read = function(key)\n      return key, nil\n    end,\n    empty = function()\n    end,\n  },\n}\n');
});

it('indents the end of an empty ordinary function expression at statement depth',()=>{
  const value:Expression={kind:'function-expr',params:[],isVararg:false,body:block()};
  const ast=chunk([{kind:'do',body:block([{kind:'local',names:['f'],values:[value]}])}]);
  expect(printLuau(ast,{indent:2})).toBe('do\n  local f = function()\n  end\nend\n');
});
