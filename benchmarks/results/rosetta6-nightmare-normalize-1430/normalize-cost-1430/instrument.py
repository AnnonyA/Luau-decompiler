from pathlib import Path
o=Path(__file__).resolve().parent
p=o/'probe/dist/decode/NormalizeControlFlow.js'
s=p.read_text()
s='''const performanceSamples = Object.create(null);
let protoIds = new WeakMap(), nextProtoId = 1;
function beginProtoSample(key, proto, factsMode) {
    let id=protoIds.get(proto);
    if (id===undefined) {id=nextProtoId++; protoIds.set(proto,id);}
    const a=performanceSamples[key] ??= {calls:0, ms:0, protoCalls:Object.create(null), modes:Object.create(null), instructions:0};
    a.calls++; a.protoCalls[id]=(a.protoCalls[id]??0)+1;
    a.instructions+=proto.instructions.length;
    a.modes[factsMode]=(a.modes[factsMode]??0)+1;
    return a;
}
function flushSamples(){
    const j={};
    for(const [key,{protoCalls,...a}] of Object.entries(performanceSamples)) {
        const counts=Object.values(protoCalls);
        j[key]={...a,distinctProtoObjects:counts.length,repeatedCalls:a.calls-counts.length,maxCallsOneProto:Math.max(0,...counts)};
    }
    process.stderr.write(JSON.stringify(j)+'\\n');
}
''' + s
for fn in ('normalizePrototype','constantsAt','buildControlFlowGraph','deadResultsBitset'):
    mark=f'function {fn}('
    assert s.count(mark)==1,fn
    mode='JSON.stringify([Boolean(args[1]?.size),Boolean(args[2]),Boolean(args[3]),Boolean(args[4])])' if fn=='constantsAt' else '"-"'
    s=s.replace(mark,f'''function {fn}(...args) {{
    const sample=beginProtoSample("{fn}",args[0],{mode});
    const start=performance.now();
    try {{ return measured_{fn}(...args); }}
    finally {{ sample.ms+=performance.now()-start; }}
}}
function measured_{fn}(''',1)
mark='    normalizationGraphs = new WeakMap();'
assert s.count(mark)==1
s=s.replace(mark,mark+'\n    const started=performance.now();',1)
mark='        normalizationGraphs = outer;'
assert s.count(mark)==1
s=s.replace(mark,mark+'\n        flushSamples();\n        process.stderr.write(JSON.stringify({normalizeMs:performance.now()-started})+"\\n");',1)
p.write_text(s)
p=o/'probe/dist/decode/ControlFlowLayout.js'
s=p.read_text()
mark='export function layoutControlFlow('
assert s.count(mark)==1
s=s.replace(mark,'''let layoutMs = 0;
let layoutCalls = 0;
export function layoutPerformance() {return {calls:layoutCalls,ms:layoutMs};}
export function layoutControlFlow(...args) {
    const start=performance.now();
    try { return measuredLayout(...args); }
    finally {layoutCalls++; layoutMs+=performance.now()-start;}
}
function measuredLayout(''',1)
p.write_text(s)
p=o/'probe/dist/decode/NormalizeControlFlow.js'
s=p.read_text()
s=s.replace('import { layoutControlFlow }','import { layoutControlFlow, layoutPerformance }',1)
s=s.replace('normalizeMs:performance.now()-started','normalizeMs:performance.now()-started,layout:layoutPerformance()',1)
p.write_text(s)
