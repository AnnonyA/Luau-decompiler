local function caller(data)
    return next(data)
end
local function walker(node)
    local next = node.next
    while next ~= nil do
        node = next
        next = node.next
    end
    return node, next
end
return caller, walker
