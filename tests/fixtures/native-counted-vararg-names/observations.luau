local function stash(...)
    return select("#",...), { ... }
end
local function includeExtra(...)
    return select("#",...) + 1, { ... }
end
local function positive(...)
    local size,payload = stash(...)
    return function()
        return unpack(payload,1,size)
    end
end
local function negative(...)
    local size,payload = includeExtra(...)
    return function()
        return unpack(payload,1,size)
    end
end
return positive,negative
