local trace, thrown = {}, {}
local muted, errMode, epoch = false, nil, 0
local function localType(value)
    epoch += 1
    if not muted then table.insert(trace, "type:"..epoch..":"..type(value)) end
    if errMode == "type" then error(thrown,0) end
    return type(value)
end
local env = setmetatable({
    script = {Parent={types={actions={}}}},
    require = function()
        table.insert(trace,"require")
        return {}
    end,
}, {__index = function(_, key)
    if key == "assert" then
        local at = epoch
        if not muted then table.insert(trace,"getAssert:"..at) end
        return function(ok,msg)
            table.insert(trace, "assert:"..at..":"..tostring(ok)..":"..tostring(msg))
            if errMode == "assert" then error(thrown,0) end
        end
    end
    if key == "type" then
        if not muted then table.insert(trace,"getType:"..epoch) end
        return localType
    end
    return getfenv()[key]
end})
local chunk = loadFixture("rodux/src/makeActionCreator.lua", env)
setfenv(chunk,env)
local create = chunk()
local caller = create("add", function(a,b,c)
    assert(a=="one" and b==nil and c=="three")
    table.insert(trace,"payload")
    return {payload=c}
end)
local result=caller("one",nil,"three")
assert(result.type=="add" and result.payload=="three")
table.insert(trace,"fields:"..result.type..":"..result.payload)
for _,failure in ipairs({"type","assert"}) do
    errMode=failure
    local ok,err=pcall(create,"stop",function() return {} end)
    assert(not ok and err==thrown)
    table.insert(trace,"identical:"..failure)
end
for _,label in ipairs(trace) do print(label) end
