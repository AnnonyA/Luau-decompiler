local function includes(node, key)
    while node ~= nil do
        if node.name == key then
            return true
        end
        node = node.up
    end
    return false
end
local root = {name = "leaf", up = {name = "stem", up = {name = "trunk"}}}
local function report(start, key)
    local found = start ~= nil
    if found and includes(start, key) then
        return "hit:" .. key
    end
    return "miss:" .. key
end
local a = report(root, "trunk")
local b = report(root, "absent")
print(a, b, report(nil, "blank"))
