from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/reconstruct/NameInference.js'
s=p.read_text()
def rep(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b,1)
rep('export function inferHumanNames(ast, options = {}) {','''function lap(label) {
    process.stderr.write(JSON.stringify({label,tick:Number(process.hrtime.bigint())/1e9,peakRssKiB:process.resourceUsage().maxRSS,...process.memoryUsage()})+'\\n');
}
export function inferHumanNames(ast, options = {}) {
    lap("names.start");''')
for mark,label in [('    const coalesced =','fold1'),('    const inlined =','coalesce'),('    const swept =','inline')]:
 start=s.index('export function inferHumanNames')
 at=s.index(mark,start)
 s=s[:at]+f'    lap("names.{label}");\n'+s[at:]
rep('    return renameChunk(swept);','    lap("names.fold2");\n    return renameChunk(swept);')
rep('    const { globals } = analyzeBindings(ast.body, captures);','    const { globals } = analyzeBindings(ast.body, captures);\n    lap("names.rename.bindings");')
rep('    const names = allocate(bindings);','    lap("names.rename.collect");\n    const names = allocate(bindings);\n    lap("names.rename.allocate");')
rep('    return { kind: "chunk", body: applyBlock(ast.body, names, [new Map()], state) };','    const output = { kind: "chunk", body: applyBlock(ast.body, names, [new Map()], state) };\n    lap("names.rename.apply");\n    return output;')
p.write_text(s)
