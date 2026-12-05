local function includes(node, key)
    while node ~= nil do
        if node.name == key then
            return true
        end
        node = node.up
    end
    return false
end
local trace = {}
local root = {name = "leaf"}
setmetatable(root, {__index = function(_, key)
    trace[#trace + 1] = key .. ":" .. tostring(debug.info(2, "n"))
    return {name = "trunk"}
end})
local function report(start, key)
    local found = start ~= nil
    if found and includes(start, key) then
        return "hit:" .. key
    end
    return "miss:" .. key
end
local a = report(root, "trunk")
local b = report(root, "absent")
print(a, b, table.concat(trace, ";"))
