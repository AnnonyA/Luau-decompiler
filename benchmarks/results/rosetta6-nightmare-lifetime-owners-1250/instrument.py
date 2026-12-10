from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/reconstruct/LocalLifetimes.js'
s=p.read_text()
start=s.index('function closeCompletedIntervals(body) {')
end=s.index('\nfunction foldAdjacentFirstOperands(',start)
part=s[start:end]
old='    for (const binding of analyzeBindings(body).bindings) {'
assert part.count(old)==1
part=part.replace('    const owners = new Map();','    const owners = new Map();\n    const demanded=new Set();')
part=part.replace('    const lastUse = new Map();','    const lastUse = new Map();\n    const bindings=analyzeBindings(body).bindings;')
part=part.replace(old,'    for (const binding of bindings) {')
part=part.replace('        const start = owners.get(binding.declaration);','        demanded.add(binding.declaration);\n        const start = owners.get(binding.declaration);')
old='        for (const use of [...binding.reads, ...binding.writes])\n            end = Math.max(end, owners.get(use.statement) ?? body.statements.length - 1);'
assert part.count(old)==1
part=part.replace(old,'        for (const use of [...binding.reads, ...binding.writes]) {\n            demanded.add(use.statement);\n            end = Math.max(end, owners.get(use.statement) ?? body.statements.length - 1);\n        }')
part=part.replace('    const finalDeclaration = Math.max(...lastUse.keys());','''    process.stderr.write(JSON.stringify({blockStatements:body.statements.length, indexed:owners.size, demanded:demanded.size, hits:[...demanded].filter(x=>owners.has(x)).length})+'\\n');
    const finalDeclaration = Math.max(...lastUse.keys());''')
s=s[:start]+part+s[end:]
p.write_text(s)
