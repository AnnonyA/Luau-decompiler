import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [api,caseName,profile,input,expected] = process.argv.slice(2);
const {decodeBytecode}=await import(pathToFileURL(api));
const bytes=fs.readFileSync(input), sha=createHash('sha256').update(bytes).digest('hex');
if(sha!==expected)throw Error('input mismatch');
for(const [mode,options] of Object.entries({default:{},extended:{extendedFramedOperations:true},explicit:{extendedFramedOperations:true,limits:{maxBytecodeBytes:16777216,maxInstructionsPerPrototype:500000}}})){
  const t=performance.now();
  try{
    const {module}=decodeBytecode(bytes,options);
    console.log(JSON.stringify({case:caseName,profile,mode,sha256:sha,bytes:bytes.length,protos:module.prototypes.length,maxOps:Math.max(...module.prototypes.map(x=>x.instructions.length)),wall_ms:performance.now()-t,rss:process.memoryUsage().rss}));
  }catch(e){console.log(JSON.stringify({case:caseName,profile,mode,sha256:sha,bytes:bytes.length,error:e.message,wall_ms:performance.now()-t}));}
}
