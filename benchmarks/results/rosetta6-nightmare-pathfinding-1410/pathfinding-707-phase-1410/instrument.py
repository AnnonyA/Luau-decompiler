from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/decompile.js'
s=p.read_text()
s='''const phaseStart = process.hrtime.bigint();
function phase(label) {
  process.stderr.write(JSON.stringify({label, seconds:Number(process.hrtime.bigint()-phaseStart)/1e9, peakRssKiB:process.resourceUsage().maxRSS, ...process.memoryUsage()})+"\\n");
}
'''+s
markers={
'        decoded = decodeBytecode(input, options);':'before-decode',
'        let reconstructionModule = normalizeControlFlow(decoded.module);':'before-normalize',
'        const fallback = guardedNumericFallback(reconstructionModule);':'normalized',
'        let reconstructed = reconstructFunction(reconstructionModule, reconstructionModule.prototypes[main.id], undefined, guardedIds);':'before-reconstruct',
'        const factories = recoverClosureFactories(chunk(reconstructed.body.statements), reconstructionModule);':'reconstructed',
'        const closurePresented = presentClosures(lowered.ast);':'closure-presentation',
'        const cleaned = cleanupAst(raw, { ...defaultCleanupOptions(options), debugNames,':'before-cleanup',
'        const helpers = new Set();':'cleaned',
'        const presented = options.foldSingleUseTemps === false ? rewritten : presentNamedTableClosures(rewritten);':'optional-rewrites',
'        const scopes = boundLocalLifetimes(':'before-scopes',
'        const scoped = groupNativeScalarLinePackets(scopes, reconstructionModule, decoded.module);':'scopes',
'        const callees = options.foldSingleUseTemps === false ? roles':'roles',
'        const structured = recoverCommonTerminalTails(guarded);':'before-structure',
'            if (options.keepDeadFunctions !== false)':'before-tail-passes',
}
for line,label in markers.items():
 assert s.count(line)==1,(label,s.count(line))
 s=s.replace(line,'        phase("'+label+'");\n'+line)
p.write_text(s)
