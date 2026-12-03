local first, second = {}, {}
observe(first, second)
local function surfaceA(fn)
    return setmetatable({raw = fn}, {__call = function(_, ...) return fn(...) end})
end
local function surfaceB(fn)
    local function adapter(x, ...)
        return fn(x, ...)
    end
    return { raw = fn, invoke = adapter }
end
local take_n = function(count, sink, a, b, c)
    assert(count >= 0, "invalid first argument to take_n")
    return sink(count, a, b, c)
end
first.take_n = surfaceA(take_n)
second.take_n = surfaceB(take_n)
local actualName = function(count)
    assert(count >= 0, "invalid first argument to alleged")
    return count
end
first.alleged = surfaceA(actualName)
second.different = surfaceB(actualName)
return first, second
