import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const [api, limits, ledger, earlier] = process.argv.slice(2);
const {instructionWidth,opcodeDescriptor}=await import(pathToFileURL(api));
const {DEFAULT_SAFETY_LIMITS:safety}=await import(pathToFileURL(limits));
const supported=Array.from({length:256},(_,i)=>i).filter(op=>opcodeDescriptor(op));
const maxWords=Math.max(...supported.map(op=>instructionWidth(op)));
assert.equal(maxWords,2);
assert.equal(safety.maxInstructionsPerPrototype,500000);
assert.equal(safety.maxBytecodeBytes,16777216);
const rows=JSON.parse(fs.readFileSync(ledger,'utf8'));
const evidence=rows.filter(x=>x.latest_pair||x.prior_verified);
const remaining=rows.filter(x=>!x.latest_pair&&!x.prior_verified);
const provenByOfficialDetail=remaining.map(x=>{
  if(x.resource==='bytecode size'&&x.reported>safety.maxBytecodeBytes)return {section:x.section,case:x.case,profile:x.profile,reportedBytes:x.reported,maxBytes:safety.maxBytecodeBytes};
  if(x.resource==='instruction count'){
    const minOperations=Math.ceil(x.reported/maxWords);
    if(minOperations>safety.maxInstructionsPerPrototype)return {section:x.section,case:x.case,profile:x.profile,reportedWords:x.reported,minOperations,maxOperations:safety.maxInstructionsPerPrototype};
  }
  return {section:x.section,case:x.case,profile:x.profile,unknown:true};
});
assert.equal(new Set(rows.map(x=>[x.section,x.case,x.profile].join('/'))).size,64);
assert.ok(provenByOfficialDetail.every(x=>!x.unknown));
const localPass=evidence.filter(x=>x.prior_verified?.status==='pass'||x.latest_pair?.candidate?.status==='pass').length;
const blockedByLocalEvidence=evidence.filter(x=>x.prior_verified?.status==='over_current_engine_instruction_cap'||(x.latest_pair?.candidate?.status==='refused'&&(x.latest_pair.opcode_count?.operations>safety.maxInstructionsPerPrototype||x.resource==='bytecode size'&&x.latest_pair.bytes>safety.maxBytecodeBytes))).length;
// The oldest exact batch stores operation counts in its separate operations.json.
// Its three candidate refusals are added only via their known published evidence.
const separate=JSON.parse(fs.readFileSync(earlier,'utf8')).filter(r=>r.operations>safety.maxInstructionsPerPrototype&&evidence.some(x=>x.case===r.case&&x.latest_pair?.candidate?.status==='refused'&&!x.latest_pair.opcode_count)).length;
assert.equal(evidence.length,localPass+blockedByLocalEvidence+separate);
const blockers=blockedByLocalEvidence+separate+provenByOfficialDetail.length;
console.log(JSON.stringify({maxWordsPerOperation:maxWords,limits:{bytes:safety.maxBytecodeBytes,operations:safety.maxInstructionsPerPrototype},localEvidenceRows:evidence.length,localPass,localConfirmedCaps:blockedByLocalEvidence+separate,officialDetailOnlyCaps:provenByOfficialDetail.length,sameInputSameLimitsOnly:{blockers,eligible:739,maxPasses:739-blockers},note:'Official-detail bounds only, no new replay of remaining rows. Ceiling conditional on same inputs, eligibility, and unchanged engine admission caps, not a forecast or score.',provenByOfficialDetail},null,2));
