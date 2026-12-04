local function memoize(fn)
    local cache = {}
    return function(n)
        local hit = cache[n]
        if hit == nil then
            hit = fn(n)
            cache[n] = hit
        end
        return hit
    end
end

local calls = 0
local recur
recur = memoize(function(n)
    calls += 1
    if n < 2 then return n end
    return recur(n - 1) + recur(n - 2)
end)

print(recur(10), recur(10), calls, recur(5))

print(debug.info(recur,"n"))
