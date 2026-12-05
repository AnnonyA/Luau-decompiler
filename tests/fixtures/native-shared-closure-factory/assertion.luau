local function errorHandler(text)
    assert(text ~= nil, "need a context")
    return function(err)
        return text .. ":" .. tostring(err)
    end
end

local function run(text, fn, ...)
    return xpcall(fn, errorHandler(text), ...)
end

local function unlike(text, fn, ...)
    assert(text ~= nil, "different check")
    return xpcall(fn, function(err)
        return text .. ":" .. tostring(err)
    end, ...)
end
local functions = {run, unlike}
local call = rawget(functions, 1)
local other = rawget(functions, 2)
print(call("x", function(a, b, c) return a, b, c end, 1, nil, 3))
print(call("y", function() error("wrong", 0) end))
print(other("z", function() error("distinct", 0) end))
