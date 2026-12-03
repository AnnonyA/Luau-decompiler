local function pack(...)
    return select("#", ...), {...}
end
local function offsetPack(...)
    return select("#", ...) + 1, {...}
end
local function forward(dispatch)
    local argsLength, args
    dispatch(function(...)
        argsLength, args = pack(...)
    end)
    return argsLength, args
end
local function shifted(dispatch)
    local total, payload
    dispatch(function(...)
        total, payload = offsetPack(...)
    end)
    return total, payload
end
local function invoke(object)
    local resultLength, result = pack(object:_unwrap())
    return resultLength, result[1], result[2], result[3]
end
return forward, shifted, invoke
