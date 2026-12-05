local function bound(x, lo, hi)
    if x < lo then return lo end
    if hi < x then return hi end
    return x
end
local function metaLess(a,b)
    local who = debug.info(2, "n")
    print("cmp", who == "bound")
    return a.n < b.n
end
local mt = { __lt = metaLess }
local lower = setmetatable({ n = 1 }, mt)
local higher = setmetatable({ n = 7 }, mt)
local opaque = setmetatable({ n = 12 }, mt)
print(bound(opaque, lower, higher).n)
