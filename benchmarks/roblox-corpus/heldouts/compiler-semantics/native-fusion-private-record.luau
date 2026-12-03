local trace, thrown, names = {}, {}, {}
local scope, input, ctor, subgraph = {}, {}, function() end, {}
local mode = "ready"
local importDisassembly, importNames = {}, {}
local actualMetatable = setmetatable
local function stamp(name)
    table.insert(trace,name)
end
local marker = {}
local package = {
    Types = marker,
    Graph = {depend = marker},
    State = {castToState = marker, peek = marker, For = {ForTypes = marker, Disassembly = importDisassembly}},
    Utility = {nicknames = importNames},
}
local env = actualMetatable({
    script = {Parent = {Parent = package}},
    require = function(value)
        if value==importDisassembly then
            return function(scopeArg, inputArg, ctorArg)
                stamp("disassembly")
                assert(scopeArg==scope and inputArg==input and ctorArg==ctor)
                if mode=="fail" then error(thrown,0) end
                return subgraph,nil,7
            end
        end
        if value==importNames then return names end
        assert(value==marker)
        return {}
    end,
    os = {clock=function() stamp("clock"); return 13 end},
    setmetatable = function(record, meta)
        stamp("metatable")
        assert(record.createdAt==13 and record.scope==scope and record.validity=="invalid")
        assert(record._disassembly==subgraph and record.dependencySet~=record.dependentSet)
        assert(type(record._EXTREMELY_DANGEROUS_usedAsValue)=="table" and #scope==0)
        return actualMetatable(record,meta)
    end,
}, {__index=getfenv()})
local For=loadFixture("fusion/src/State/For/init.luau", env)()
local result=For(scope,input,ctor)
assert(result.kind=="For" and #scope==1 and scope[1]==result.oldestTask and names[scope[1]]=="For")
assert(table.concat(trace,",")=="clock,disassembly,metatable")
print("constructed",result.kind,#scope,table.concat(trace,","))
local dependency={dependentSet={[result]=true}}
result.dependencySet[dependency]=true
scope[1]()
assert(result.scope==nil and dependency.dependentSet[result]==nil)
print("cleaned",result.scope==nil,dependency.dependentSet[result]==nil)
table.clear(scope)
table.clear(trace)
mode="fail"
local ok,reason=pcall(For,scope,input,ctor)
assert(not ok and reason==thrown and #scope==0)
assert(table.concat(trace,",")=="clock,disassembly")
print("discarded",ok,reason==thrown,#scope,table.concat(trace,","))
