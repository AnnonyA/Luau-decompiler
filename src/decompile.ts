import {recoverNativeSnapshotAliases} from "./reconstruct/NativeSnapshotAliases.js";
import {recoverNativeOrderedCallPackets} from "./reconstruct/NativeOrderedCallPackets.js";
import {recoverNativeCapturedReadDecisions} from "./reconstruct/NativeCapturedReadDecisions.js";
import {recoverNativeGuardedNumericRolls} from "./reconstruct/NativeGuardedNumericRolls.js";
import {recoverNativeRecordClosureOrder} from "./reconstruct/NativeRecordClosureOrder.js";
import {simplifyTruthContextPresentation} from "./reconstruct/TruthContextPresentation.js";
import {recoverGuardedScalarFallbacks} from "./reconstruct/GuardedScalarFallbacks.js";
import {recoverPrivateValueShortCircuit} from "./reconstruct/PrivateValueShortCircuit.js";
import {recoverNativeIteratorScalarTails} from "./reconstruct/NativeIteratorScalarTails.js";
import {recoverNativeScalarLookupGuards} from "./reconstruct/NativeScalarLookupGuards.js";
import {recoverNativeDecisionOperands} from "./reconstruct/NativeDecisionOperands.js";
import {recoverNativeScalarGuardTails} from "./reconstruct/NativeScalarGuardTails.js";
import {recoverNativeScalarMethodGuards} from "./reconstruct/NativeScalarMethodGuards.js";
import {recoverNativeEnclosedIteratorRegions} from "./reconstruct/NativeEnclosedIteratorRegions.js";
import {recoverNativeIteratorDecisions} from "./reconstruct/NativeIteratorDecisions.js";
import {recoverNativeIteratorQueries} from "./reconstruct/NativeIteratorQueries.js";
import {recoverNativeInlineTuples} from "./reconstruct/NativeInlineTuples.js";
import {recoverNativeGuardSequences} from "./reconstruct/NativeGuardSequences.js";
import {recoverNativeParallelIndexedWrites} from "./reconstruct/NativeParallelIndexedWrites.js";
import {recoverNativeNestedGuardCalls} from "./reconstruct/NativeNestedGuardCalls.js";
import {nativeFixedBuiltinTails} from "./print/NativeFixedTails.js";
import {recoverNativeConstructorOperands} from "./reconstruct/NativeConstructorOperands.js";
import {factorNativePrimitiveGuards} from "./reconstruct/PrimitiveGuardTrees.js";
import {nativeUnfoldedReturnLayout} from "./reconstruct/Reconstructor.js";
import {recoverBooleanDecisionTrees} from "./reconstruct/BooleanDecisionTrees.js";
import {recoverNativePropertyLoopRegions} from "./reconstruct/NativePropertyLoopRegions.js";
import {recoverNativeDecisionRegions} from "./reconstruct/NativeDecisionRegions.js";
import {recoverNativeReturnLadders} from "./reconstruct/NativeReturnLadders.js";
import {recoverRestoredValueChains} from "./reconstruct/RestoredValueChains.js";
import {recoverNativeAppendReturnRegions} from "./reconstruct/NativeAppendReturnRegions.js";
import {recoverNativeVoidCallRegions} from "./reconstruct/NativeVoidCallRegions.js";
import {recoverNativeNumericSteps} from "./reconstruct/NativeNumericSteps.js";
import {recoverNativeInlineCallbacks} from "./reconstruct/NativeInlineCallbacks.js";
import {omitRedundantLiteralTypes} from "./reconstruct/LiteralTypePresentation.js";
import {recoverNativeLocalPermutations} from "./reconstruct/NativeLocalPermutations.js";
import {restorePhysicalReturnBranches} from "./reconstruct/PhysicalReturnBranches.js";
import {recoverEmptyTableDeclarations} from "./reconstruct/EmptyTableDeclarations.js";
import {recoverParameterUpdates} from "./reconstruct/ParameterUpdates.js";
import {applyNativeLocalTypes} from "./reconstruct/WireLocalTypes.js";
import {recoverIndexedCompounds} from "./reconstruct/IndexedCompounds.js";
import {recoverNativeProjectionCalls} from "./reconstruct/NativeProjectionCalls.js";
import {recoverNativeBooleanPackets} from "./reconstruct/NativeBooleanPackets.js";
import {recoverNativeScalarCallPackets} from "./reconstruct/NativeScalarCallPackets.js";
import {recoverNativeCallbackPools} from "./reconstruct/NativeCallbackPools.js";
import {recoverDeclarationPackets} from "./reconstruct/ExpressionDeclarationPackets.js";
import {restorePrivateReadHelpers} from "./reconstruct/PrivateReadHelpers.js";
import {recoverSharedSameOriginArms} from "./ast/SharedSameOriginArms.js";
import {restoreNativeClosureArrayLoops} from "./reconstruct/NativeClosureArrayLoops.js";
import {recoverClosedRecordOrder} from "./reconstruct/ClosedRecordOrder.js";
import {restorePhysicalForwardDeclarations} from "./reconstruct/PhysicalForwardDeclarations.js";
import {recoverAllocationOrder} from "./reconstruct/AllocationOrder.js";
import { normalizeControlFlow } from "./decode/NormalizeControlFlow.js";
import { applyOptionalRewrites } from "./reconstruct/OptionalRewrites.js";
import {recoverPressureLifetimePackets} from "./reconstruct/PressureLifetimePackets.js";
import { boundLocalLifetimes, recoverLateOrderedOperands } from "./reconstruct/LocalLifetimes.js";
import { validateAst, type ValidationFailure } from "./ast/AstValidator.js";
import type { Chunk } from "./ast/Ast.js";
import { chunk } from "./ast/Ast.js";
import { cleanupAst, type CleanupOptions } from "./ast/AstCleanup.js";
import { presentClosures, presentNamedTableClosures } from "./ast/ClosurePresentation.js";
import { foldTemporaries } from "./ast/TempFolding.js";
import { decodeBytecode, type DecodeOptions, type DecodeResult } from "./decode/Decoder.js";
import { BytecodeError } from "./decode/BytecodeError.js";
import type { BytecodeModule } from "./decode/Prototype.js";
import type { BytecodeProfile } from "./decode/BytecodeProfile.js";
import { Opcode } from "./decode/Opcode.js";
import { DiagnosticBag, type Diagnostic } from "./diagnostics.js";
import { disassembleModule } from "./disasm/Disassembler.js";
import { printLuau, hasArtificialComments, type PrintOptions } from "./print/LuauPrinter.js";
import { reconstructFunction } from "./reconstruct/Reconstructor.js";
import { lowerClosureIdentity } from "./reconstruct/ClosureIdentityLowering.js";
import { recoverClosureFactories } from "./reconstruct/ClosureInlineRecovery.js";
import { applyRuntimeContext, parseRuntimeContext, type RuntimeContext } from "./reconstruct/RuntimeContext.js";
import { styleLocalNames, type NameStyleOptions } from "./reconstruct/NameStyle.js";
import { recoverFunctionEvidence } from "./reconstruct/FunctionEvidence.js";
import { inlineHelperLines, recoverInlineCalls } from "./reconstruct/InlineRecovery.js";

export type TypeAnnotationMode = "off" | "functions" | "useful";

export interface DecompileOptions extends DecodeOptions, PrintOptions, NameStyleOptions {
  debugNames?: boolean;
  typeAnnotations?: TypeAnnotationMode;
  ifExpressions?: boolean;
  earlyReturn?: boolean;
  earlyContinue?: boolean;
  foldSingleUseTemps?: boolean;
  unfoldModuleTables?: boolean;
  keepDeadFunctions?: boolean;
  rerollUnrolledLoops?: boolean;
  interpolatedStrings?: boolean;
  mathConstants?: boolean;
  /** Recover proven numeric calls from retained helpers expanded by O2. */
  recoverInlinedFunctions?: boolean;
  /** Live-game naming hints. Pass `false` to ignore any collected context. */
  runtimeContext?: RuntimeContext | false;
}

export interface DecompileSuccess {
  ok: true;
  source: string;
  ast: Chunk;
  module: BytecodeModule;
  profile: BytecodeProfile;
  diagnostics: Diagnostic[];
  disassembly: string;
  validation: ValidationFailure[];
}

export interface DecompileFailure {
  ok: false;
  error: string;
  code: string;
  diagnostics: Diagnostic[];
}

export type DecompileResult = DecompileSuccess | DecompileFailure;

export function defaultCleanupOptions(options: DecompileOptions = {}): CleanupOptions {
  return {
    typeAnnotations: options.typeAnnotations ?? "useful",
    ifExpressions: options.ifExpressions ?? true,
    earlyReturn: options.earlyReturn ?? true,
    earlyContinue: options.earlyContinue ?? true,
    foldSingleUseTemps: options.foldSingleUseTemps ?? true,
    unfoldModuleTables: options.unfoldModuleTables ?? true,
    interpolatedStrings: options.interpolatedStrings ?? true,
    mathConstants: options.mathConstants ?? false,
  };
}

export function decompile(input: Uint8Array | ArrayBuffer, options: DecompileOptions = {}): DecompileResult {
  const diagnostics = new DiagnosticBag();
  let decoded: DecodeResult;
  try {
    decoded = decodeBytecode(input, options);
  } catch (error) {
    if (error instanceof BytecodeError) {
      diagnostics.error(error.code, error.message);
      return { ok: false, error: error.message, code: error.code, diagnostics: [...diagnostics.all] };
    }
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.error("internal", message);
    return { ok: false, error: message, code: "internal", diagnostics: [...diagnostics.all] };
  }

  for (const note of decoded.profile.notes) {
    diagnostics.info("profile", note);
  }

  // Decoding experimental class instructions is useful for inspection, but
  // the source AST does not represent classes yet. Do not report success
  // after silently dropping their constructors or method registration.
  for (const prototype of decoded.module.prototypes) {
    for (const instruction of prototype.instructions) {
      if (instruction.opcode === Opcode.NEWCLASS || instruction.opcode === Opcode.NEWCLASSMEMBER ||
          instruction.opcode === Opcode.CONSTRUCT || instruction.opcode === Opcode.FINCONSTRUCT) {
        const error = `unsupported opcode ${instruction.mnemonic} in prototype ${prototype.id} at pc ${instruction.pc}: experimental class source reconstruction is not implemented`;
        diagnostics.error("unsupported-opcode", error, { prototypeId: prototype.id, pc: instruction.pc });
        return { ok: false, error, code: "unsupported-opcode", diagnostics: [...diagnostics.all] };
      }
    }
  }

  for (const prototype of decoded.module.prototypes) {
    if (!prototype.constants.some(constant => constant.kind === "vector")) continue;
    const firstUses = new Map<number, number>();
    for (const instruction of prototype.instructions) {
      const index = instruction.constantIndex;
      if (index !== undefined && !firstUses.has(index)) firstUses.set(index, instruction.pc);
    }
    prototype.constants.forEach((constant, index) => {
      if (constant.kind !== "vector") return;
      diagnostics.warning("vector-constructor-assumption",
        `prototype ${prototype.id} K${index} is a ${constant.precise ? "64" : "32"}-bit vector constant; reconstructed vector.create requires the native constructor and compatible VM vector size/precision and recompilation options. The bytecode does not identify a callable constructor or the host configuration.`,
        { prototypeId: prototype.id, pc: firstUses.get(index) });
    });
  }

  const main = decoded.module.prototypes[decoded.module.mainProtoId];
  if (!main) {
    return { ok: false, error: "missing main prototype", code: "main", diagnostics: [...diagnostics.all] };
  }

  try {
    const reconstructionModule = normalizeControlFlow(decoded.module);
    const reconstructed = reconstructFunction(reconstructionModule, reconstructionModule.prototypes[main.id]!,undefined,
      {nativeParameterTypeAnnotations:options.typeAnnotations!=="off"});
    const factories = recoverClosureFactories(chunk(reconstructed.body.statements), reconstructionModule);
    const callbackPools=options.recoverInlinedFunctions===false?undefined:recoverNativeCallbackPools(factories.ast,reconstructionModule);
    const lowered = lowerClosureIdentity(callbackPools?.ast??factories.ast, reconstructionModule);
    const resolvedKeys = new Set([...lowered.resolvedKeys,...(callbackPools?.keys??[])]);
    const originalDiagnostic = (diagnostic: Diagnostic): Diagnostic => {
      if (diagnostic.prototypeId === undefined || diagnostic.pc === undefined) return diagnostic;
      const instruction = reconstructionModule.prototypes[diagnostic.prototypeId]?.instructions.find(insn => insn.pc === diagnostic.pc);
      return instruction?.originalPc === undefined ? diagnostic : { ...diagnostic, pc: instruction.originalPc };
    };
    for (const diagnostic of factories.diagnostics) {
      diagnostics.push(originalDiagnostic(diagnostic));
      if (diagnostic.code !== "closure-identity-native-inline" || diagnostic.prototypeId === undefined) continue;
      const instruction = reconstructionModule.prototypes[diagnostic.prototypeId]?.instructions.find(instruction => instruction.pc === diagnostic.pc);
      if (instruction?.opcode === Opcode.DUPCLOSURE) resolvedKeys.add(`${diagnostic.prototypeId}:${instruction.d}`);
    }
    for (const diagnostic of reconstructed.closureIdentityDiagnostics) {
      const instruction = diagnostic.prototypeId !== undefined && diagnostic.pc !== undefined
        ? reconstructionModule.prototypes[diagnostic.prototypeId]?.instructions.find(instruction => instruction.pc === diagnostic.pc) : undefined;
      if (diagnostic.code === "closure-identity-unresolved" && instruction?.opcode === Opcode.DUPCLOSURE &&
          resolvedKeys.has(`${diagnostic.prototypeId}:${instruction.d}`)) continue;
      diagnostics.push(originalDiagnostic(diagnostic));
    }
    const raw = presentClosures(lowered.ast);
    const debugNames = new Set(reconstructionModule.prototypes.flatMap((prototype) => prototype.locals.map((local) => local.name)));
    const declarationNamesByPrototype = new Map(reconstructionModule.prototypes.map(prototype =>
      [prototype.id, new Set([...prototype.locals.map(local => local.name),
        ...(reconstructed.declaredLocalsByPrototype.get(prototype.id) ?? [])])]));
    const cleaned = cleanupAst(raw, { ...defaultCleanupOptions(options), debugNames,
      inferredSourceNames: reconstructed.declaredLocals, declarationNamesByPrototype,
      nameStems: reconstructed.nameStems, workingNames: reconstructed.workingNames });
    const helpers = new Set<string>();
    const restored = options.recoverInlinedFunctions === false ? cleaned
      : recoverInlineCalls(cleaned, inlineHelperLines(reconstructionModule), helpers);
    const recovered = helpers.size === 0 || options.foldSingleUseTemps === false
      ? restored : foldTemporaries(restored, { argumentsOf: helpers });
    const readHelpers=options.recoverInlinedFunctions===false?recovered:restorePrivateReadHelpers(recovered,inlineHelperLines(reconstructionModule,true));
    const rewritten = options.mathConstants || options.rerollUnrolledLoops || options.keepDeadFunctions === false || options.unfoldModuleTables !== false
      ? applyOptionalRewrites(readHelpers, {
      mathConstants: options.mathConstants ?? false,
      rerollUnrolledLoops: options.rerollUnrolledLoops ?? false,
      keepDeadFunctions: options.keepDeadFunctions ?? true,
      unfoldModuleTables: options.unfoldModuleTables ?? true,
    }) : readHelpers;
    const presented = options.foldSingleUseTemps === false ? rewritten : presentNamedTableClosures(rewritten);
    const contextual = options.runtimeContext === false ? presented : applyRuntimeContext(presented, options.runtimeContext);
    const bounded = boundLocalLifetimes(styleLocalNames(recoverFunctionEvidence(contextual, {...options,preferSourceDeclarations:true}), options), {...options,markPressureScopes:options.foldSingleUseTemps!==false});
    const pressures=options.foldSingleUseTemps===false?bounded:recoverPressureLifetimePackets(bounded,reconstructionModule);
    const locals = options.foldSingleUseTemps===false?pressures:restorePhysicalForwardDeclarations(pressures,reconstructionModule);
    const ordered = options.foldSingleUseTemps===false?locals:recoverNativeRecordClosureOrder(recoverAllocationOrder(locals,reconstructionModule),reconstructionModule);
    const records=options.foldSingleUseTemps===false?ordered:recoverClosedRecordOrder(ordered,reconstructionModule);
    const loops=options.foldSingleUseTemps===false?records:restoreNativeClosureArrayLoops(records,reconstructionModule);
    const declarations=options.foldSingleUseTemps===false?loops:recoverDeclarationPackets(loops,decoded.module,reconstructionModule);
    const operands=options.foldSingleUseTemps===false?declarations:recoverLateOrderedOperands(declarations);
    const packets=options.foldSingleUseTemps===false||!callbackPools?.keys.size?operands:recoverNativeScalarCallPackets(operands);
    const booleans=options.foldSingleUseTemps===false?packets:recoverNativeBooleanPackets(packets,reconstructionModule);
    const projected=options.foldSingleUseTemps===false||options.recoverInlinedFunctions===false?undefined:recoverNativeProjectionCalls(booleans,reconstructionModule);
    const projectedAst=options.foldSingleUseTemps===false?booleans:recoverIndexedCompounds(projected?.ast??booleans,reconstructionModule);
    const finalAst=options.foldSingleUseTemps===false?projectedAst:
      recoverParameterUpdates(recoverSharedSameOriginArms(projectedAst),reconstructionModule);
    const typed=(options.typeAnnotations??"useful")==="useful"
      ? omitRedundantLiteralTypes(applyNativeLocalTypes(finalAst,reconstructionModule),reconstructionModule) : finalAst;
    const sourceAst=options.foldSingleUseTemps===false?typed:
      recoverNativeLocalPermutations(recoverEmptyTableDeclarations(typed,reconstructionModule),reconstructionModule);
    const callbacks=options.foldSingleUseTemps===false?sourceAst:
      recoverNativeInlineCallbacks(sourceAst,reconstructionModule);
    const reconstructedCalls=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeVoidCallRegions(recoverNativeNumericSteps(callbacks,reconstructionModule),reconstructionModule);
    const appended=reconstructedCalls&&recoverNativeAppendReturnRegions(reconstructedCalls.ast,reconstructionModule);
    const decisions=appended&&recoverNativeDecisionRegions(appended.requiresOptimization2?recoverRestoredValueChains(appended.ast):appended.ast,reconstructionModule);
    const lookupGuards=decisions&&recoverNativeScalarLookupGuards(decisions.ast,reconstructionModule);
    const decisionOperands=decisions&&(decisions.requiresOptimization2||lookupGuards?.requiresOptimization2?
      recoverNativeDecisionOperands(lookupGuards?.ast??decisions.ast):lookupGuards?.ast??decisions.ast);
    const propertyLoops=decisionOperands&&recoverNativePropertyLoopRegions(decisionOperands,reconstructionModule);
    const settled=propertyLoops?.ast??decisions?.ast??reconstructedCalls?.ast??callbacks;
    const nestedGuards=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeNestedGuardCalls(settled,reconstructionModule);
    const bundled=nestedGuards?.requiresOptimization2?recoverNativeGuardSequences(nestedGuards.ast,reconstructionModule):nestedGuards?.ast??settled;
    const tuples=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeInlineTuples(bundled,reconstructionModule);
    const iteratorQueries=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeIteratorQueries(tuples?.ast??bundled,reconstructionModule);
    const queries=iteratorQueries?.requiresOptimization2?recoverNativeEnclosedIteratorRegions(recoverNativeIteratorDecisions(iteratorQueries.ast,reconstructionModule),reconstructionModule):
      iteratorQueries?.ast??tuples?.ast??bundled;
    const methodGuards=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeScalarMethodGuards(queries,reconstructionModule);
    const baseSource=restorePhysicalReturnBranches(methodGuards?.requiresOptimization2?recoverNativeIteratorScalarTails(recoverNativeScalarGuardTails(methodGuards.ast),reconstructionModule):queries);
    const physical=options.foldSingleUseTemps===false?baseSource:
      recoverNativeParallelIndexedWrites(recoverNativeConstructorOperands(baseSource,reconstructionModule),reconstructionModule);
    const structured=options.foldSingleUseTemps===false||options.ifExpressions===false?physical:
      factorNativePrimitiveGuards(recoverBooleanDecisionTrees(recoverPrivateValueShortCircuit(recoverGuardedScalarFallbacks(recoverNativeReturnLadders(physical,reconstructionModule)))));
    const rolls=options.foldSingleUseTemps===false?undefined:
      recoverNativeGuardedNumericRolls(simplifyTruthContextPresentation(structured),reconstructionModule);
    const capturedReads=options.recoverInlinedFunctions===false||options.foldSingleUseTemps===false?undefined:
      recoverNativeCapturedReadDecisions(rolls?.ast??structured,reconstructionModule);
    const presentedCalls=capturedReads?.ast??rolls?.ast??structured;
    const ast=options.foldSingleUseTemps===false?presentedCalls:recoverNativeOrderedCallPackets(recoverNativeSnapshotAliases(presentedCalls,reconstructionModule),reconstructionModule);
    const validation = validateAst(ast);
    for (const failure of validation) {
      diagnostics.error(failure.code, failure.message);
    }

    const optimization2 = factories.requiresOptimization2 || callbackPools?.requiresOptimization2 ||
      projected?.requiresOptimization2 || reconstructedCalls?.requiresOptimization2 || appended?.requiresOptimization2 ||
      decisions?.requiresOptimization2 || propertyLoops?.requiresOptimization2 || nestedGuards?.requiresOptimization2 || tuples?.requiresOptimization2 || iteratorQueries?.requiresOptimization2 || methodGuards?.requiresOptimization2 || lookupGuards?.requiresOptimization2 || rolls?.requiresOptimization2 || capturedReads?.requiresOptimization2;
    const nativeUnoptimized = !optimization2 && nativeUnfoldedReturnLayout(decoded.module);
    const printOptions: PrintOptions = {indent: options.indent ?? 4, unicodeStrings: options.unicodeStrings,
      upvalueComments: options.upvalueComments, functionLineComments: options.functionLineComments, preferConst: options.preferConst,
      interpolatedStrings: options.interpolatedStrings, recoverCalleeAliases: options.recoverInlinedFunctions !== false, nativeUnoptimized,
      ...(optimization2?{nativeFixedBuiltinTails:nativeFixedBuiltinTails(ast,reconstructionModule)}:{})};
    const printedSource = printLuau(ast, printOptions);
    // Preserve a proven original compiler mode. This carries native call
    // boundaries even when a consumer normally recompiles at a higher level.
    const source = optimization2 ? `--!optimize 2\n${printedSource}` :
      nativeUnoptimized ? `--!optimize 0\n${printedSource}` : printedSource;
    // Opt-in metadata comments are deliberate. Still verify the same AST with
    // annotations disabled so comments cannot conceal an accidental token.
    const bareSource = options.upvalueComments || options.functionLineComments
      ? printLuau(ast, {...printOptions, upvalueComments: false, functionLineComments: false}) : printedSource;
    if (hasArtificialComments(bareSource)) {
      diagnostics.error("comments", "printer emitted a comment");
    }

    return {
      ok: true,
      source,
      ast,
      module: decoded.module,
      profile: decoded.profile,
      diagnostics: [...diagnostics.all],
      disassembly: disassembleModule(decoded.module),
      validation,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.error("pipeline", message);
    return { ok: false, error: message, code: "pipeline", diagnostics: [...diagnostics.all] };
  }

}

export function decodeOnly(input: Uint8Array | ArrayBuffer, options: DecodeOptions = {}): DecodeResult {
  return decodeBytecode(input, options);
}

export function parseQueryOptions(query: URLSearchParams): DecompileOptions {
  const indentRaw = query.get("indent");
  const indent = indentRaw === "tab" ? "tab" : indentRaw === "2" ? 2 : 4;
  const typeAnnotations = (query.get("type_annotations") as TypeAnnotationMode | null) ?? "useful";
  const runtimeRaw = query.get("runtime_context");
  let runtimeContext: RuntimeContext | false | undefined;
  if (runtimeRaw === "false") {
    runtimeContext = false;
  } else if (runtimeRaw) {
    try {
      runtimeContext = parseRuntimeContext(JSON.parse(runtimeRaw));
    } catch {
      runtimeContext = undefined;
    }
  }
  return {
    indent,
    generatedNames: query.get("generated_names") === "compact" ? "compact" : "readable",
    nameCasing: parseNameCasing(query.get("name_casing")),
    typeAnnotations: ["off", "functions", "useful"].includes(typeAnnotations) ? typeAnnotations : "useful",
    ifExpressions: query.get("if_expressions") !== "false",
    earlyReturn: query.get("early_return") !== "false",
    interpolatedStrings: query.get("interpolated_strings") !== "false",
    mathConstants: query.get("math_constants") === "true",
    earlyContinue: query.get("early_continue") !== "false",
    foldSingleUseTemps: query.get("fold_single_use_temps") !== "false",
    unfoldModuleTables: query.get("unfold_module_tables") !== "false",
    keepDeadFunctions: query.get("keep_dead_functions") !== "false",
    rerollUnrolledLoops: query.get("reroll_unrolled_loops") === "true",
    preferConst: query.get("prefer_const") === "true",
    unicodeStrings: query.get("unicode_strings") !== "false",
    upvalueComments: query.get("upvalue_comments") === "true",
    functionLineComments: query.get("function_line_comments") === "true",
    recoverInlinedFunctions: query.get("recover_inlined_functions") !== "false",
    runtimeContext,
  };
}

function parseNameCasing(value: string | null): NameStyleOptions['nameCasing'] {
  return value === 'camelCase' || value === 'snake_case' || value === 'PascalCase' ? value : 'preserve';
}
