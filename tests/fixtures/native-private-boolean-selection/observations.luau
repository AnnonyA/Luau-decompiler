local function chosen(usePair, a, b, inspect)
    return if usePair then a == b or a ~= a and b ~= b
        else inspect(a,b) ~= nil and a == b
end
local function preserves(a,b,inspect)
    local result
    local expose=function() return result end
    if a == b then
        result = true
        inspect(expose)
    else
        result = false
    end
    return result,expose
end
return chosen,preserves
