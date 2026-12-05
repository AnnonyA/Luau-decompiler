local function tap(x)
    return debug.info(1, "n") .. tostring(x)
end
local function factory()
    return function() return tap end
end
local a = (true and factory)()
local b = (true and factory)()
print(a == b, a() == tap, b() == tap)
print(tap(1), tap(2))
tap = function(x) return tostring(x) .. "changed" end
print(tap(3), tap(4), tap(5))
print(a() == tap, b() == tap)
