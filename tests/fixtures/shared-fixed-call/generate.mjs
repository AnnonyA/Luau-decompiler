import {writeFileSync} from 'node:fs';
const root=new URL('../../../dist/decode/',import.meta.url).href;
const {writeBytecode,abc,ad}=await import(root+'BytecodeWriter.js');
const {Opcode:O}=await import(root+'Opcode.js');
const n=(value)=>({kind:'number',value}), s=(value)=>({kind:'string',value});
const a=(op,A,B=0,C=0)=>abc(O[op],A,B,C), j=(op,A,D)=>ad(O[op],A,D);
const callback={
  maxStackSize:5,numParams:1,numUpvalues:1, constants:[n(1),s('print')],
  instructions:[
    a('GETUPVAL',1,0),a('ADDK',1,1,0),a('SETUPVAL',1,0),
    a('GETGLOBAL',2),1,a('MOVE',3,0),a('MOVE',4,1),a('CALL',2,3,1),j('LOADN',2,3),
    j('JUMPIFLT',1,2),2,a('RETURN',0,2),
    a('LOADNIL',0),a('RETURN',0,2),
  ],
};
for(const [id,operand,bridge] of [['same',2,'JUMP'],['different',0,'JUMP'],['monitor',2,'JUMPBACK'],['single',2,'JUMP']]){
 const worker={
  maxStackSize:8,numParams:3,numUpvalues:0,
  instructions:id==='single'? [
    j('JUMPIF',0,2),a('MOVE',3,1),j('JUMP',0,1),a('MOVE',3,1),a('MOVE',4,2),
    a('CALL',3,2,2),j('JUMPIF',3,1),j('JUMPBACK',0,-5),a('RETURN',3,2),
  ]:[
    j('JUMPIF',0,3),a('MOVE',3,1),a('MOVE',4,operand),j(bridge,0,2),a('MOVE',3,1),a('MOVE',4,2),
    a('CALL',3,2,2),j('JUMPIF',3,1),j('JUMPBACK',0,-5),a('RETURN',3,2),
  ],
 };
 const root={
  maxStackSize:12,numParams:0,numUpvalues:0,isVararg:true,children:[worker,id==='same'||id==='single'?callback:{...callback,constants:[...callback.constants,s('stop')],instructions:[...callback.instructions.slice(0,8),j('LOADK',0,2),a('RETURN',0,2)]}],constants:[s('x'),s('y'),s('print')],
  instructions:[
    a('PREPVARARGS',0),j('LOADN',0,0),j('NEWCLOSURE',1,1),a('CAPTURE',1,0),j('NEWCLOSURE',2,0),
    a('MOVE',4,2),a('LOADB',5,0),a('MOVE',6,1),j('LOADK',7,0),a('CALL',4,4,2),
    a('GETGLOBAL',5),2,a('MOVE',6,4),a('LOADNIL',7),a('CALL',5,3,1),j('LOADN',0,0),
    a('MOVE',4,2),a('LOADB',5,1),a('MOVE',6,1),j('LOADK',7,1),a('CALL',4,4,2),
    a('GETGLOBAL',5),2,a('MOVE',6,4),a('LOADNIL',7),a('CALL',5,3,1),a('CLOSEUPVALS',0),a('RETURN',0,1),
  ],
 };
 writeFileSync(new URL(id+'.luauc',import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
}
