local ok1, e1 = pcall(function()
    local obj = nil
    return obj.field
end)
local ok2, e2 = pcall(function(t)
    return 1 + t
end, {})
print(ok1, e1, ok2, e2)
