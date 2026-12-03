local env, calls, thrown, mode = nil, {}, {}, "ok"
local proxy=setmetatable({}, {__index=function(_,field)
    table.insert(calls,field)
    if mode=="missing" and field=="WillUpdate" then return nil end
    if mode=="throw" and field=="ShouldUpdate" then error(thrown,0) end
    return field=="Render" and "WillUpdate" or field
end})
env=setmetatable({script={Parent={ComponentLifecyclePhase={}}},require=function()return proxy end},{__index=getfenv()})
local function init()
    local chunk=loadFixture("roact/src/invalidSetStateMessages.lua",env)
    setfenv(chunk,env)
    return chunk()
end
local records=init()
local order={}
for k in pairs(records) do table.insert(order,k) end
print("lookup-and-order",table.concat(calls,","),table.concat(order,","))
print("collision",string.find(records.WillUpdate,"render method",1,true)~=nil,records.Render==nil)
table.clear(calls)
mode="missing"
local ok,reason=pcall(init)
print("nil-key",ok,string.find(tostring(reason),"table index is nil",1,true)~=nil,table.concat(calls,","))
table.clear(calls)
mode="throw"
ok,reason=pcall(init)
print("error-object",ok,reason==thrown,table.concat(calls,","))
