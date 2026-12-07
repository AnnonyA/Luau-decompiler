import {restoreNativeSharedClosureFactories} from "./reconstruct/NativeSharedClosureFactories.js";
import {restoreNativeGuardedRecursiveCalls} from "./reconstruct/NativeGuardedRecursiveCalls.js";
import {restoreNativeCallbackResultPackets} from "./reconstruct/NativeCallbackResultPackets.js";
import {restoreNativeWrappedIteratorFactories} from "./reconstruct/NativeWrappedIteratorFactories.js";
import { restoreNativeGuardWriteClosure } from "./reconstruct/NativeGuardWriteClosure.js";
import { restoreNativeTableClosureFactories } from "./reconstruct/NativeTableClosureFactories.js";
import { restoreNativeClosureTuples } from "./reconstruct/NativeClosureTuples.js";
import {recoverLegacyConcatHandoffs} from "./reconstruct/LegacyConcatHandoffs.js";
import {reuseFreshClosureFactories} from "./reconstruct/NativeFreshClosureFactories.js";
import { recoverDeclaredContractFormalNames } from "./reconstruct/DeclaredContractFormalNames.js";
import { recoverMetamethodRoleNames } from "./reconstruct/MetamethodRoleNames.js";
import { recoverNativeMetamethodKeyNames } from "./reconstruct/NativeMetamethodKeyNames.js";
import { recoverNativeAssertedParameterLabels } from "./reconstruct/NativeAssertedParameterLabels.js";
import { recoverDocumentedClosureOwnership } from "./reconstruct/DocumentedClosureOwnership.js";
import { restoreLinkedClosureNames } from "./reconstruct/LinkedClosureNames.js";
import type { Statement } from "./ast/Ast.js";
import { nativeSeparateReturnSlots } from "./reconstruct/NativeSeparateReturnSlots.js";
import { recoverNativeEmptyTableInitializers } from "./reconstruct/NativeEmptyTableInitializers.js";
import { recoverNativeClosureLocalBindings } from "./reconstruct/NativeClosureLocalBindings.js";
import { recoverArrayConsumerNames } from "./reconstruct/ArrayConsumerNames.js";
import { recoverNativeNestedConstructorSchedule } from "./reconstruct/NativeNestedConstructorSchedule.js";
import { recoverNativeForTailGuards } from "./reconstruct/NativeForTailGuards.js";
import { recoverNativeKeyedClosureInitializer, recoverNativeKeyedMetatableCallback, recoverNativeReturnedMetatableClosure } from "./reconstruct/NativeKeyedClosureInitializer.js";
import { recoverNativeModuleSchedule } from "./reconstruct/NativeModuleSchedule.js";
import { recoverNativeExportFieldDeclaration } from "./reconstruct/NativeExportFieldDeclaration.js";
import { recoverNativeClosureCallRecords } from "./reconstruct/NativeClosureCallRecords.js";
import { recoverNativeScopedFlagNames } from "./reconstruct/NativeScopedFlagNames.js";
import { recoverNativeStableGuardLadders } from "./reconstruct/NativeStableGuardLadders.js";
import { recoverNativeTerminalTails } from "./reconstruct/NativeTerminalTails.js";
import {recoverTerminalFallbackLadders} from "./reconstruct/TerminalFallbackLadders.js";
import { recoverNativeSharedCallTails } from "./reconstruct/NativeSharedCallTails.js";
import { recoverNativePrivateTemplateRecords } from "./reconstruct/NativePrivateTemplateRecords.js";
import { recoverNativeTerminalGuards } from "./reconstruct/NativeTerminalGuards.js";
import { recoverNativeRepeatedCallSites } from "./reconstruct/NativeRepeatedCallSites.js";
import { recoverNativeBranchStoreReturns } from "./reconstruct/NativeBranchStoreReturns.js";
import { recoverIndexedStoreRoles } from "./reconstruct/IndexedStoreRoles.js";
import { recoverNativeDelayedKeyedStores } from "./reconstruct/NativeDelayedKeyedStores.js";
import { recoverNativeFieldFunctions } from "./reconstruct/NativeFieldFunctions.js";
import { recoverNativeRecordPreludes } from "./reconstruct/NativeRecordPreludes.js";
import { recoverNativeO0MixedRecords } from "./reconstruct/NativeO0MixedRecords.js";
import { recoverNativeMetatableClosurePackets } from "./reconstruct/NativeMetatableClosurePackets.js";
import { recoverNativeMetatableFields } from "./reconstruct/NativeMetatableFields.js";
import { recoverNativeIndexRecordFold } from "./reconstruct/NativeIndexRecordFold.js";
import { recoverNativeIndexRecordO0Fold } from "./reconstruct/NativeIndexRecordO0Fold.js";
import { recoverNativeGenericVararg } from "./reconstruct/NativeGenericVararg.js";
import { recoverRelativeIndexRoles } from "./reconstruct/RelativeIndexRoles.js";
import { recoverNativeMetatableArguments } from "./reconstruct/NativeMetatableArguments.js";
import { recoverNativeAssertArguments } from "./reconstruct/NativeAssertArguments.js";
import { recoverNativeBranchReturnSelect } from "./reconstruct/NativeBranchReturnSelect.js";
import { recoverPromiseRoleNames } from "./reconstruct/PromiseRoleNames.js";
import { recoverLifecycleScopeNames } from "./reconstruct/LifecycleScopeNames.js";
import { recoverObserverScopeNames } from "./reconstruct/ObserverScopeNames.js";
import { recoverProtectedPackNames } from "./reconstruct/ProtectedPackNames.js";
import { recoverPrototypeReceiverNames } from "./reconstruct/PrototypeReceiverNames.js";
import { recoverReconcilerNodeNames } from "./reconstruct/ReconcilerNodeNames.js";
import { recoverComponentLiteralNames } from "./reconstruct/ComponentLiteralNames.js";
import { recoverAssertedParameterLabels } from "./reconstruct/AssertedParameterLabels.js";
import { recoverSpecialKeyCacheNames } from "./reconstruct/SpecialKeyCacheNames.js";
import { recoverLifecycleDestructorNames } from "./reconstruct/LifecycleDestructorNames.js";
import { recoverPrototypeClassNames } from "./reconstruct/PrototypeClassNames.js";
import { recoverPrototypeStores } from "./reconstruct/PrototypeStores.js";
import { recoverNativeCallScopes } from "./reconstruct/NativeCallScope.js";
import { recoverGuardedDebugAliases } from "./reconstruct/GuardedDebugAliases.js";
import { recoverNativeNilDeclarations } from "./reconstruct/NativeNilDeclarations.js";
import { recoverNativeBranchLocalJoin } from "./reconstruct/NativeBranchLocalJoin.js";
import { recoverPrivateArraySuffixes } from "./reconstruct/PrivateArraySuffixes.js";
import { recoverO0PrivateRecords } from "./reconstruct/O0PrivateRecords.js";
import { recoverNativeParameterDefaults } from "./reconstruct/NativeParameterDefaults.js";
import { recoverForwardConstructors } from "./reconstruct/ForwardConstructors.js";
import { recoverPrivateTemplateTails } from "./reconstruct/PrivateTemplateTails.js";
import { recoverPrivateBooleanSelections, recoverSharedScalarFallbacks } from "./ast/StructureRefinement.js";
import { recoverInlineNativeCallees } from "./reconstruct/InlineNativeCallees.js";
import { recoverNativeLeadingCallFold } from "./reconstruct/NativeLeadingCallFold.js";
import { recoverPreallocatedCallArguments } from "./reconstruct/PreallocatedCallArguments.js";
import { recoverPrivateParallelSwaps } from "./reconstruct/PrivateParallelSwaps.js";
import {reconcileWrittenLocalTypes} from "./reconstruct/InferredLocalTypes.js";
import {recoverNativeTailCompound} from "./reconstruct/NativeTailCompound.js";
import {restoreReturnedNativeRecordName} from "./reconstruct/ReturnedNativeRecordName.js";
import {recoverDirectModuleReturn} from "./reconstruct/DirectModuleReturn.js";
import {recoverNativeMethodClosureArgument,recoverNativeInsertClosureArgument} from "./reconstruct/NativeMethodClosureArgument.js";
import {recoverNativeLexicalWrites} from "./reconstruct/NativeLexicalWrites.js";
import { restoreNativeInitializedArrayNames } from "./reconstruct/NativeInitializedArrayNames.js";
import {restoreNativeProxyContractName} from "./reconstruct/NativeProxyContractNames.js";
import {recoverNativeConditionalLabels} from "./reconstruct/NativeConditionalLabels.js";
import {recoverNativeRecordClosureTransfer,recoverNativeO0RecordClosureTransfer} from "./reconstruct/NativeRecordClosureTransfer.js";
import {recoverNativeRecordCallPrefix} from "./reconstruct/NativeRecordCallPrefix.js";
import {recoverNamedScalarExport} from "./reconstruct/NamedScalarExport.js";
import {recoverCallArgumentScratch} from "./reconstruct/CallArgumentScratch.js";
import {removeImpossibleLoopGuards} from "./reconstruct/ImpossibleLoopGuards.js";
import { restoreNativeCapturedRecordWrites } from "./reconstruct/NativeCapturedRecordWrites.js";
import { restoreNativeCapturedTemplateReads } from "./reconstruct/NativeCapturedTemplateReads.js";
import { restoreNativeFoldedNumberCaptures } from "./reconstruct/NativeFoldedNumberCaptures.js";
import { restoreNativeFoldedOperandRoles } from "./reconstruct/NativeFoldedOperandRoles.js";
import { restoreNativeFoldedScalarLeaves } from "./reconstruct/NativeFoldedScalarLeaves.js";
import { restoreNativeLateCapturedCallee } from "./reconstruct/NativeLateCapturedCallee.js";
import { restoreNativeAppendedTableClosure } from "./reconstruct/NativeAppendedTableClosure.js";
import { restoreNativeReturnArmOrder } from "./reconstruct/NativeReturnArmOrder.js";
import { restoreNativeRefValIteratorFactory } from "./reconstruct/NativeRefValIteratorFactory.js";
import { annotateNativeFormals, preserveNativeCapturedLocals } from "./reconstruct/NativeFormalTypes.js";
import { restoreDebugShadowNames } from "./reconstruct/DebugShadowNames.js";
import { recoverEqualitySearchContracts } from "./reconstruct/EqualitySearchContracts.js";
import { recoverNativeFinalResultJoins } from "./reconstruct/NativeFinalResultJoins.js";
import { recoverCollectionPredicateContracts } from "./reconstruct/CollectionPredicateContracts.js";
import { recoverGenericArrayContracts } from "./reconstruct/GenericArrayContracts.js";
import { recoverQualifiedModuleNames } from "./reconstruct/QualifiedModuleNames.js";
import { recoverInterpolationParameterNames } from "./reconstruct/InterpolationParameterNames.js";
import { recoverTestContextNames } from "./reconstruct/TestContextNames.js";
import { recoverConstructorReceiverNames } from "./reconstruct/ConstructorReceiverNames.js";
import { recoverFactoryVariantNames } from "./reconstruct/FactoryVariantNames.js";
import { recoverPackageRootNames } from "./reconstruct/PackageRootNames.js";
import { recoverNumericArrayRoles } from "./reconstruct/NumericArrayRoles.js";
import { recoverCollectionCallbackNames } from "./reconstruct/CollectionCallbackNames.js";
import { recoverScalarDefaultValues } from "./reconstruct/ScalarDefaultValues.js";
import { recoverComparisonScratch } from "./reconstruct/ComparisonScratch.js";
import { recoverCommonTerminalTails } from "./reconstruct/CommonTerminalTails.js";
import { guardedNumericFallback, normalizeControlFlow } from "./decode/NormalizeControlFlow.js";
import { applyOptionalRewrites } from "./reconstruct/OptionalRewrites.js";
import { releaseWeakResultScopes } from "./reconstruct/WeakResultLifetimes.js";
import { recoverNativeRootLifetimes } from "./reconstruct/NativeRootLifetimes.js";
import { boundLocalLifetimes } from "./reconstruct/LocalLifetimes.js";
import { groupNativeScalarLinePackets } from "./reconstruct/NativeScalarLinePackets.js";
import { consolidatePrivateCallFences } from "./reconstruct/LocalCallFencePlacement.js";
import { placeRootCallAliases } from "./reconstruct/RootCallAliasPlacement.js";
import { recoverNativeEmptyRecordWrites, recoverNativeParallelRecordWrites, recoverNativeParallelLocalRenewals } from "./reconstruct/NativeEmptyRecordWrites.js";
import { groupFixedTailDebugDeclarations } from "./reconstruct/DebugDeclarations.js";
import { validateAst, type ValidationFailure } from "./ast/AstValidator.js";
import type { Chunk } from "./ast/Ast.js";
import { chunk } from "./ast/Ast.js";
import { cleanupAst, type CleanupOptions } from "./ast/AstCleanup.js";
import { presentClosures, presentNamedTableClosures } from "./ast/ClosurePresentation.js";
import { foldTemporaries } from "./ast/TempFolding.js";
import { recoverAdjacentLocalInitializers } from "./ast/AdjacentLocalInitializers.js";
import { recoverCallEvaluationPackets } from "./ast/CallEvaluationPackets.js";
import { recoverNativeOrderedGuardPackets } from "./ast/NativeOrderedGuardPackets.js";
import { recoverIndexedCompoundAssignments } from "./ast/IndexedCompoundAssignments.js";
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
  /** Keep native callback origins when exporting with a fixed source header. */
  nativeLinePrefix?: number;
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

// Late source cleanup assumes structured regions. Cap the size of a
// speculative reconstruction before passing it to the costlier cleanup
// walks; ordinary reconstruction is unaffected. Count occurrences even
// when a source expression is shared in memory but printed several times.
function exceedsGuardedNumericBudget(root: unknown): boolean {
  const work = [root];
  let budget = 1 << 17;
  while (work.length) {
    const value = work.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const element of value) work.push(element);
      continue;
    }
    if ("kind" in value && typeof value.kind === "string" && --budget < 0) return true;
    for (const child of Object.values(value)) if (child && typeof child === "object") work.push(child);
  }
  return false;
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
    let reconstructionModule = normalizeControlFlow(decoded.module);
    let reconstructed = reconstructFunction(reconstructionModule, reconstructionModule.prototypes[main.id]!);
    const fallback = guardedNumericFallback(reconstructionModule);
    if (fallback && exceedsGuardedNumericBudget(reconstructed.body)) {
      reconstructionModule = fallback;
      reconstructed = reconstructFunction(reconstructionModule, reconstructionModule.prototypes[main.id]!);
    }
    const factories = recoverClosureFactories(chunk(reconstructed.body.statements), reconstructionModule);
    const lowered = lowerClosureIdentity(factories.ast, reconstructionModule);
    const resolvedKeys = new Set(lowered.resolvedKeys);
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
    const closurePresented = presentClosures(lowered.ast);
    const raw = (!options.nameCasing || options.nameCasing === "preserve")
      ? restoreNativeInitializedArrayNames(closurePresented, reconstructionModule, decoded.module, true)
      : closurePresented;
    const debugNames = new Set(reconstructionModule.prototypes.flatMap((prototype) => prototype.locals.map((local) => local.name)));
    const declarationNamesByPrototype = new Map(reconstructionModule.prototypes.map(prototype =>
      [prototype.id, new Set([...prototype.locals.map(local => local.name),
        ...(reconstructed.declaredLocalsByPrototype.get(prototype.id) ?? [])])]));
    const cleaned = cleanupAst(raw, { ...defaultCleanupOptions(options), debugNames,
      nativeSeparateReturnSlots: nativeSeparateReturnSlots(decoded.module, reconstructionModule),
      inferredSourceNames: reconstructed.declaredLocals, declarationNamesByPrototype,
      nameStems: reconstructed.nameStems, workingNames: reconstructed.workingNames });
    const helpers = new Set<string>();
    const restored = options.recoverInlinedFunctions === false ? cleaned
      : recoverInlineCalls(cleaned, inlineHelperLines(reconstructionModule), helpers, decoded.module);
    const recovered = helpers.size === 0 || options.foldSingleUseTemps === false
      ? restored : foldTemporaries(restored, { argumentsOf: helpers });
    const rewritten = options.mathConstants || options.rerollUnrolledLoops || options.keepDeadFunctions === false || options.unfoldModuleTables !== false
      ? applyOptionalRewrites(recovered, {
      mathConstants: options.mathConstants ?? false,
      rerollUnrolledLoops: options.rerollUnrolledLoops ?? false,
      keepDeadFunctions: options.keepDeadFunctions ?? true,
      unfoldModuleTables: options.unfoldModuleTables ?? true,
    }, decoded.module) : recovered;
    const presented = options.foldSingleUseTemps === false ? rewritten : presentNamedTableClosures(rewritten);
    const contextual = options.runtimeContext === false ? presented : applyRuntimeContext(presented, options.runtimeContext);
    const grouped = groupFixedTailDebugDeclarations(contextual, reconstructionModule, decoded.module);
    const scopes = boundLocalLifetimes(releaseWeakResultScopes(styleLocalNames(recoverFunctionEvidence(grouped, {...options,nativeLocalNames:debugNames}), options), reconstructionModule), options, {raw:decoded.module, normalized:reconstructionModule});
    const scoped = groupNativeScalarLinePackets(scopes, reconstructionModule, decoded.module);
    if (!options.nameCasing || options.nameCasing === "preserve") restoreDebugShadowNames(scoped, reconstructionModule, decoded.module);
    const scratch = options.foldSingleUseTemps === false ? scoped : recoverComparisonScratch(scoped, reconstructionModule);
    // Late role proofs do not override an explicit identifier style.
    const preserveCasing = !options.nameCasing || options.nameCasing === "preserve";
    let roles = options.foldSingleUseTemps === false ? scratch : recoverCallArgumentScratch(scratch, reconstructionModule);
    if (preserveCasing) {
      roles = recoverPackageRootNames(roles, debugNames);
      roles = recoverNumericArrayRoles(roles, debugNames);
      roles = recoverRelativeIndexRoles(roles, debugNames);
      roles = recoverIndexedStoreRoles(roles, debugNames);
      roles = recoverCollectionCallbackNames(roles, debugNames);
      roles = recoverFactoryVariantNames(roles, debugNames);
      roles = recoverConstructorReceiverNames(roles, debugNames);
      roles = recoverTestContextNames(roles, debugNames);
      roles = recoverInterpolationParameterNames(roles, debugNames);
      roles = recoverQualifiedModuleNames(roles, debugNames);
      roles = recoverPromiseRoleNames(roles, debugNames);
      roles = recoverLifecycleScopeNames(roles, debugNames);
      roles = recoverLifecycleDestructorNames(roles, debugNames);
      roles = recoverPrototypeClassNames(roles, debugNames);
    }
    const callees = options.foldSingleUseTemps === false ? roles
      : recoverInlineNativeCallees(roles, reconstructionModule, decoded.module);
    const swaps = options.foldSingleUseTemps === false ? callees : recoverPrivateParallelSwaps(callees);
    const defaults = options.ifExpressions === false ? swaps : recoverScalarDefaultValues(swaps);
    const guarded = options.earlyContinue === false ? defaults : removeImpossibleLoopGuards(defaults);
    const structured = recoverCommonTerminalTails(guarded);
    let ast = recoverNativeFinalResultJoins(structured, reconstructionModule);
    if (options.typeAnnotations !== "off") {
      ast = recoverGenericArrayContracts(ast, debugNames, preserveCasing);
      ast = recoverCollectionPredicateContracts(ast, debugNames, preserveCasing);
      ast = recoverEqualitySearchContracts(ast, debugNames, preserveCasing);
      annotateNativeFormals(ast, reconstructionModule, decoded.module);
    }
    if (options.foldSingleUseTemps !== false) {
      ast = recoverPrivateTemplateTails(ast, decoded.module);
      ast = recoverNativePrivateTemplateRecords(ast, reconstructionModule, decoded.module);
      ast = recoverPrivateArraySuffixes(ast, decoded.module);
      ast = recoverO0PrivateRecords(ast, reconstructionModule, decoded.module);
      ast = recoverPrototypeStores(ast, reconstructionModule, decoded.module);
      ast = recoverNativeDelayedKeyedStores(ast, reconstructionModule, decoded.module);
      ast = recoverNativeCallScopes(ast, reconstructionModule, decoded.module);
      ast = recoverNativeLeadingCallFold(ast, reconstructionModule, decoded.module);
      if (preserveCasing) ast = recoverPreallocatedCallArguments(ast, reconstructionModule, decoded.module);
      ast = recoverNativeAssertArguments(ast, reconstructionModule, decoded.module);
      ast = recoverNativeMetatableArguments(ast, reconstructionModule, decoded.module);
      ast = recoverNativeMetatableFields(ast, reconstructionModule, decoded.module);
      ast = recoverNativeFieldFunctions(ast, reconstructionModule, decoded.module);
      ast = recoverNativeIndexRecordFold(ast, reconstructionModule, decoded.module);
      ast = recoverNativeIndexRecordO0Fold(ast, reconstructionModule, decoded.module);
      ast = recoverNativeGenericVararg(ast, reconstructionModule, decoded.module);
      ast = recoverGuardedDebugAliases(ast, reconstructionModule, decoded.module);
      ast = recoverNativeBranchLocalJoin(ast, reconstructionModule, decoded.module);
      if (options.keepDeadFunctions !== false) ast = recoverNativeNilDeclarations(ast, decoded.module);
      ast = recoverForwardConstructors(ast, decoded.module);
      ast = recoverNativeParameterDefaults(ast, decoded.module);
      ast = recoverDirectModuleReturn(ast, reconstructionModule, decoded.module);
      if (preserveCasing) ast = recoverNamedScalarExport(ast, reconstructionModule, decoded.module);
      ast = recoverNativeRecordCallPrefix(ast, reconstructionModule, decoded.module);
    }
    if (!options.nameCasing || options.nameCasing === "preserve") ast = restoreReturnedNativeRecordName(ast, reconstructionModule, decoded.module);
    ast = recoverNativeTailCompound(ast, reconstructionModule, decoded.module);
    ast = recoverNativeBranchStoreReturns(ast, reconstructionModule, decoded.module);
    ast = recoverNativeRepeatedCallSites(ast, reconstructionModule, decoded.module);
    ast = recoverNativeSharedCallTails(ast, reconstructionModule, decoded.module);
    ast = recoverNativeStableGuardLadders(ast, reconstructionModule, decoded.module);
    if (!options.nameCasing || options.nameCasing === "preserve") ast = recoverNativeScopedFlagNames(ast, reconstructionModule, decoded.module);
    if (options.earlyReturn !== false) ast = recoverNativeTerminalGuards(ast, reconstructionModule, decoded.module);
    if (options.earlyContinue !== false) ast = recoverNativeForTailGuards(ast, reconstructionModule, decoded.module);
    if (options.ifExpressions !== false) {
      ast = recoverNativeBranchReturnSelect(ast, reconstructionModule, decoded.module);
      ast = recoverPrivateBooleanSelections(ast);
      ast = recoverSharedScalarFallbacks(ast);
    }
    if (preserveCasing) ast = recoverObserverScopeNames(ast, debugNames);
    if (preserveCasing) ast = recoverProtectedPackNames(ast, debugNames);
    if (preserveCasing) ast = recoverPrototypeReceiverNames(ast, debugNames);
    if (preserveCasing) {
      ast = recoverReconcilerNodeNames(ast, debugNames);
      ast = recoverComponentLiteralNames(ast, debugNames);
      ast = recoverNativeAssertedParameterLabels(ast, debugNames, reconstructionModule, decoded.module);
      ast = recoverSpecialKeyCacheNames(ast, debugNames);
      ast = recoverNativeConditionalLabels(ast, reconstructionModule, decoded.module);
      ast = recoverRelativeIndexRoles(ast, debugNames);
    }
    // Recover names on the proved receiver/field declarations before
    // turning those declarations back into constructor/argument expressions.
    if(options.foldSingleUseTemps !== false) {
      ast = recoverNativeRecordClosureTransfer(ast, reconstructionModule, decoded.module);
      ast = recoverNativeO0RecordClosureTransfer(ast, reconstructionModule, decoded.module);
      ast = recoverNativeClosureCallRecords(ast, reconstructionModule, decoded.module);
      ast = recoverNativeKeyedClosureInitializer(ast, reconstructionModule, decoded.module);
      ast = recoverNativeKeyedMetatableCallback(ast, reconstructionModule, decoded.module);
      ast = recoverNativeReturnedMetatableClosure(ast, reconstructionModule, decoded.module);
      ast = recoverNativeExportFieldDeclaration(ast, reconstructionModule, decoded.module);
      const protectedInitializers=new Set<Statement>();
      ast = recoverNativeModuleSchedule(ast, reconstructionModule, decoded.module, protectedInitializers);
      ast = recoverNativeNestedConstructorSchedule(ast, decoded.module);
      ast = recoverNativeEmptyTableInitializers(ast, decoded.module, protectedInitializers);
      ast = recoverNativeClosureLocalBindings(ast, reconstructionModule, decoded.module);
      ast = recoverNativeMethodClosureArgument(ast, reconstructionModule, decoded.module);
      ast = recoverNativeInsertClosureArgument(ast, reconstructionModule, decoded.module);
    }
    if (preserveCasing) ast = restoreNativeProxyContractName(ast);
    if (preserveCasing) ast = restoreNativeInitializedArrayNames(ast, reconstructionModule, decoded.module);
    if (preserveCasing) ast = recoverNativeLexicalWrites(ast, reconstructionModule, decoded.module);
    if (preserveCasing) {
      const rawNames = new Set(decoded.module.prototypes.flatMap(p => p.locals.map(l => l.name)));
      if (decoded.module.prototypes.every(p => p.locals.length === 0 && p.upvalueNames.length === 0))
        restoreLinkedClosureNames(ast, reconstructionModule);
      ast = recoverAssertedParameterLabels(ast, rawNames, reconstructionModule, decoded.module);
      ast = recoverNativeMetamethodKeyNames(ast, rawNames, reconstructionModule, decoded.module);
      ast = recoverMetamethodRoleNames(ast, rawNames, reconstructionModule, decoded.module);
      ast = recoverDocumentedClosureOwnership(ast, reconstructionModule, decoded.module);
    }
    if (preserveCasing) ast = recoverDeclaredContractFormalNames(ast, reconstructionModule, decoded.module, debugNames);
    if (preserveCasing) ast = recoverArrayConsumerNames(ast, debugNames);
    if (!options.typeAnnotations || options.typeAnnotations === "useful") ast = reconcileWrittenLocalTypes(ast);
    if (options.ifExpressions !== false) {
      ast = recoverTerminalFallbackLadders(ast);
      recoverNativeTerminalTails(ast);
    }
    if (options.recoverInlinedFunctions !== false) {
      reuseFreshClosureFactories(ast,reconstructionModule);
      restoreNativeClosureTuples(ast,reconstructionModule);
      restoreNativeTableClosureFactories(ast,reconstructionModule);
      restoreNativeRefValIteratorFactory(ast,decoded.module,reconstructionModule);
    }
    ast = recoverNativeRootLifetimes(ast, reconstructionModule, decoded.module);
    if (options.foldSingleUseTemps !== false) {
      ast = recoverAdjacentLocalInitializers(ast);
      ast = recoverCallEvaluationPackets(ast, reconstructionModule, decoded.module);
      ast = recoverNativeOrderedGuardPackets(ast, reconstructionModule, decoded.module);
      ast = recoverIndexedCompoundAssignments(ast);
      ast = recoverNativeMetatableClosurePackets(ast, reconstructionModule, decoded.module);
      const publishedRecords = recoverNativeRecordPreludes(ast, reconstructionModule, decoded.module);
      if (publishedRecords !== ast) ast = recoverCallEvaluationPackets(publishedRecords, reconstructionModule, decoded.module);
      ast = recoverNativeO0MixedRecords(ast, reconstructionModule, decoded.module);
    }
    if (options.foldSingleUseTemps !== false) {
      ast = recoverNativeEmptyRecordWrites(ast, reconstructionModule, decoded.module);
      ast = recoverNativeParallelRecordWrites(ast, reconstructionModule, decoded.module);
      ast = recoverNativeParallelLocalRenewals(ast, reconstructionModule, decoded.module);
      ast = consolidatePrivateCallFences(ast);
      ast = placeRootCallAliases(ast, decoded.module);
    }
    if (options.typeAnnotations !== "off") {
      ast = restoreNativeFoldedNumberCaptures(ast, decoded.module, reconstructionModule);
      ast = restoreNativeFoldedOperandRoles(ast, decoded.module, reconstructionModule);
      restoreNativeFoldedScalarLeaves(ast, decoded.module, reconstructionModule);
      restoreNativeLateCapturedCallee(ast, decoded.module, reconstructionModule);
      restoreNativeReturnArmOrder(ast, decoded.module, reconstructionModule);
      if (options.foldSingleUseTemps !== false)
        restoreNativeAppendedTableClosure(ast, decoded.module, reconstructionModule);
      restoreNativeCapturedRecordWrites(ast, decoded.module, reconstructionModule);
      restoreNativeCapturedTemplateReads(ast, decoded.module, reconstructionModule);
      if (options.recoverInlinedFunctions !== false && options.ifExpressions !== false)
        restoreNativeGuardWriteClosure(ast, decoded.module, reconstructionModule);
      if (options.recoverInlinedFunctions !== false) restoreNativeWrappedIteratorFactories(ast, decoded.module, reconstructionModule);
      if (options.recoverInlinedFunctions !== false) restoreNativeCallbackResultPackets(ast, decoded.module, reconstructionModule);
      if (options.recoverInlinedFunctions !== false) restoreNativeGuardedRecursiveCalls(ast, decoded.module, reconstructionModule);
      if (options.recoverInlinedFunctions !== false) restoreNativeSharedClosureFactories(ast, decoded.module, reconstructionModule);
    }
    ast = recoverLegacyConcatHandoffs(ast, reconstructionModule);
    const validation = validateAst(ast);
    for (const failure of validation) {
      diagnostics.error(failure.code, failure.message);
    }

    const printOptions: PrintOptions = {nativeLinePrefix:options.nativeLinePrefix,indent: options.indent ?? 4, unicodeStrings: options.unicodeStrings,
      upvalueComments: options.upvalueComments, functionLineComments: options.functionLineComments, preferConst: options.preferConst,
      interpolatedStrings: options.interpolatedStrings};
    if (options.typeAnnotations !== "off") preserveNativeCapturedLocals(ast, decoded.module, reconstructionModule);
    const printedSource = printLuau(ast, printOptions);
    const source = factories.requiresOptimization2 ? `--!optimize 2\n${printedSource}` : printedSource;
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
