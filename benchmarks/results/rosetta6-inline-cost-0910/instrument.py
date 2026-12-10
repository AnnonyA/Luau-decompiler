from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/reconstruct/NameInference.js'
s=p.read_text()
def rep(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b,1)
rep('export function inferHumanNames(ast, options = {}) {','''let inlineStats;
function measure(label, run) {
    const start=process.hrtime.bigint();
    try { return run(); } finally {
        const count = inlineStats[label] ??= {calls:0, ms:0};
        count.calls++;
        count.ms+=Number(process.hrtime.bigint()-start)/1e6;
    }
}
export function inferHumanNames(ast, options = {}) {''')
rep('    const inlined = { kind: "chunk", body: fold ? inlineOwnedTables(coalesced.body) : coalesced.body };','''    inlineStats={};
    const inlined = { kind: "chunk", body: fold ? measure("total",()=>inlineOwnedTables(coalesced.body)) : coalesced.body };
    process.stderr.write(JSON.stringify(inlineStats)+'\\n');''')
start=s.index('function inlineStatements(statements)')
end=s.index('function replaceIndexedNode(',start)
a=s[start:end]
for old,new in [
 ('const { bindings } = analyzeBindings(body);','const { bindings } = measure("analysis",()=>analyzeBindings(body));'),
 ('exclusiveTree ??= treeChecks-- > 0 && hasExclusiveNodes(body);','exclusiveTree ??= treeChecks-- > 0 && measure("exclusive",()=>hasExclusiveNodes(body));'),
 ('replaceIndexedNode(target, node, initializer, path)','measure("indexedReplace",()=>replaceIndexedNode(target,node,initializer,path))'),
 ('replaceOneNode(target, node, initializer)','measure("pathReplace",()=>replaceOneNode(target,node,initializer))'),
 ('replaceReferences(target, replacements)','measure("replaceTarget",()=>replaceReferences(target,replacements))'),
 ('replaceReferences({ kind: "block", statements: remaining }, replacements, () => { insertions++; })','measure("replaceAll",()=>replaceReferences({ kind: "block", statements: remaining }, replacements, () => { insertions++; }))'),
 ('hasExclusiveNodes(initializer)','measure("exclusiveInit",()=>hasExclusiveNodes(initializer))'),
 ('return tablePrefix(target, node);','return measure("prefixFirst",()=>tablePrefix(target,node));'),
]:
 assert a.count(old)==1,old
 a=a.replace(old,new)
s=s[:start]+a+s[end:];p.write_text(s)
