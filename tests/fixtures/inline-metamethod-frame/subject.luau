local trace = {}
local function project(object)
    return object.Value + 7
end
local function consume(object)
    return project(object) + 11
end
local object = setmetatable({}, {__index = function(_, key)
    table.insert(trace, debug.info(2, "n"))
    assert(key == "Value")
    return 13
end})
local ok, answer = pcall(consume, object)
assert(ok)
print(answer, table.concat(trace, ","))
