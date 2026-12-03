local trace, fault, third = {}, {}, {}
local fail = false
local global = getfenv()
local env = setmetatable({
    script = {Parent={types={actions={}}}},
    require = function() return {} end,
}, {__index = function(_, key)
    if key ~= "setmetatable" then return global[key] end
    table.insert(trace,"lookup")
    return function(result,meta)
        table.insert(trace,result.name..":"..type(meta.__call))
        if fail then error(fault,0) end
        return setmetatable(result,meta), nil, third
    end
end})
local chunk = loadFixture("rodux/src/makeActionCreator.lua", env)
setfenv(chunk,env)
local create = chunk()
local function mk(label)
    return table.pack(create(label, function(x,y,z)
        assert(x == "left" and y == nil and z == "right")
        return {value=z}
    end))
end
local one,two=mk("one"),mk("two")
assert(one[1] ~= two[1] and getmetatable(one[1]).__call ~= getmetatable(two[1]).__call)
local a,b=one[1]("left",nil,"right"),two[1]("left",nil,"right")
print("result",a.type,a.value,b.type,b.value)
print("arity",one.n,two.n,one[2]==nil,two[2]==nil,one[3]==third,two[3]==third)
fail=true
local ok,why=pcall(mk,"three")
print("failure",ok,why==fault)
print("trace",table.concat(trace,","))
