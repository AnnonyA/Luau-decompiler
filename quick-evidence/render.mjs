import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";

const [engine, input, output] = process.argv.slice(2).map(p=>path.resolve(p));
const {decompile,parseQueryOptions} = await import(pathToFileURL(path.join(engine,"dist/decompile.js")));
const {formatDecompiledSource} = await import(pathToFileURL(path.join(engine,"dist/print/SourcePresentation.js")));
fs.mkdirSync(output,{recursive:true});
const manifest=JSON.parse(fs.readFileSync(path.join(input,"manifest.json"),"utf8"));
const options=parseQueryOptions(new URLSearchParams());
for(const row of manifest){
  const id=row.name+"-"+row.profile;
  const bytes=fs.readFileSync(path.join(input,"bytes",id+".luauc"));
  if(createHash("sha256").update(bytes).digest("hex")!==row.sha256) throw Error("Wrong bytes for "+id);
  const result=decompile(bytes,options);
  if(!result.ok||result.diagnostics.some(d=>d.severity==="error"))throw Error("Decompilation failed: "+id);
  fs.writeFileSync(path.join(output,id+".luau"), formatDecompiledSource(result));
}
