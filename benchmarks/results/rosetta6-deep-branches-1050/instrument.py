from pathlib import Path
p=Path(__file__).resolve().parent/'probe/dist/reconstruct/Reconstructor.js'
s=p.read_text()
def rep(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b,1)
first=s.index('class ')
# Counters bounded by real prototype/block pairs. Emit every few hundred
# thousand calls because the original run never reaches ordinary process exit.
s='''const profileCounters = new Map();
const profileRegions = new Map();
let totalProfileCalls=0;
let profileDepth=0, peakProfileDepth=0;
function recordProfile(proto, label, region) {
  const key=proto+":"+label;
  profileCounters.set(key,(profileCounters.get(key)??0)+1);
  if(region!==undefined) {
    const k=proto+":"+region;
    profileRegions.set(k,(profileRegions.get(k)??0)+1);
  }
  if ((++totalProfileCalls & 4095) === 0) {
    process.stderr.write(JSON.stringify({calls:totalProfileCalls, peakDepth:peakProfileDepth,
      counters:Object.fromEntries(profileCounters),
      uniqueIfRegions:profileRegions.size,
      hot:[...profileRegions].sort((a,b)=>b[1]-a[1]).slice(0,10)})+'\\n');
  }
}
'''+s
rep('    tryIf(basic, stop, visited) {','''    tryIf(basic, stop, visited) {
        recordProfile(this.proto.id,"tryIf",basic.id);
        return this.probeTryIf(basic,stop,visited);
    }
    probeTryIf(basic, stop, visited) {''')
rep('    tryValueIf(basic, thenId, elseId, join, last) {','''    tryValueIf(basic, thenId, elseId, join, last) {
        const result=this.probeValueIf(basic,thenId,elseId,join,last);
        recordProfile(this.proto.id,result?"valueSuccess":"valueDecline");
        return result;
    }
    probeValueIf(basic, thenId, elseId, join, last) {''')
rep('    tryBooleanGuardPrelude(basic, register) {','''    tryBooleanGuardPrelude(basic, register) {
        const result=this.probeBooleanGuardPrelude(basic,register);
        recordProfile(this.proto.id,result?"booleanSuccess":"booleanDecline");
        return result;
    }
    probeBooleanGuardPrelude(basic, register) {''')
at='    restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending, savedPendingState, savedNames, savedScopes, savedPhiNames, savedDeclaredPhis) {'
rep(at,at+'\n        recordProfile(this.proto.id,"restoreValueIf");')
at='        const cached = this.definitionUses.get(key);'
rep(at,at+'\n        recordProfile(this.proto.id,cached?"defCacheHit":"defCacheMiss");')
import re
m=re.search(r'^    emitRange\((.*?)\) \{',s,re.M)
assert m
params=m.group(1)
args=','.join(x.split('=')[0].strip() for x in params.split(','))
rep(m.group(0),m.group(0)+f'''
        peakProfileDepth=Math.max(peakProfileDepth,++profileDepth);
        try {{ return this.probeEmitRange({args}); }}
        finally {{ --profileDepth; }}
    }}
    probeEmitRange({params}) {{''')
p.write_text(s)
