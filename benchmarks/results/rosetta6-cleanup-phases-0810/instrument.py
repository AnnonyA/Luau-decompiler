from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/ast/AstCleanup.js'
s=p.read_text()
def rep(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b,1)
rep('export function cleanupAst(ast, options) {','''export function cleanupAst(ast, options) {
    const lap = label => process.stderr.write(JSON.stringify({label, peakRssKiB:process.resourceUsage().maxRSS, tick:Number(process.hrtime.bigint())/1e9, ...process.memoryUsage()})+'\\n');
    lap("cleanup.start");''')
rep('    const structured =', '    lap("cleanup.repair");\n    const structured =')
rep('    const fold =', '    lap("cleanup.transform");\n    const fold =')
rep('    const refined = refineStructure(returns(fold(parallel)), { ifExpressions: options.ifExpressions, guards: options.earlyReturn });','''    lap("cleanup.parallel");
    const firstFold=fold(parallel);
    lap("cleanup.fold1");
    const firstReturns=returns(firstFold);
    lap("cleanup.returns1");
    const refined = refineStructure(firstReturns, { ifExpressions: options.ifExpressions, guards: options.earlyReturn });
    lap("cleanup.refine");''')
rep('    const folded = annotateFoldedLocals(fold(refined), options);','''    const secondFold = fold(refined);
    lap("cleanup.fold2");
    const folded = annotateFoldedLocals(secondFold, options);
    lap("cleanup.annotate");''')
rep('    return options.ifExpressions ? recoverPrivateLogicalReturns(finalizeReturnExpressions(named, options.nativeSeparateReturnSlots)) : named;','''    lap("cleanup.names");
    const result = options.ifExpressions ? recoverPrivateLogicalReturns(finalizeReturnExpressions(named, options.nativeSeparateReturnSlots)) : named;
    lap("cleanup.returns2");
    return result;''')
p.write_text(s)
