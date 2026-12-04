local function oneArm(x, y, step, report)
    local n = 0
    if x == y or false and x then
        step("equal")
        n += 1
    end
    if x < y or false and y then
        step("less")
        n += 2
    end
    if step("guard") or false and x then
        step("taken")
        n += 4
    end
    return report(n), nil, n + 1
end
local mt = {}
local log = {}
mt.__eq = function(a, b)
    table.insert(log, "eq:" .. a.name .. ":" .. b.name)
    return a.value == b.value
end
mt.__lt = function(a, b)
    table.insert(log, "lt:" .. a.name .. ":" .. b.name)
    if a.name == "err" then error("marked error") end
    return a.value < b.value
end
local function test(x, y, take)
    log = {}
    local ok, a, b, c = pcall(oneArm, x, y, function(key)
        table.insert(log, key)
        return take
    end, function(n)
        table.insert(log, "return")
        return n
    end)
    print(ok, if ok then a else tostring(a):match("marked error"), b, c, table.concat(log,","))
end
test(setmetatable({name="a",value=1},mt),setmetatable({name="b",value=1},mt),false)
test(setmetatable({name="a",value=1},mt),setmetatable({name="b",value=2},mt),true)
test(setmetatable({name="err",value=1},mt),setmetatable({name="b",value=2},mt),true)
test(0/0, 1, false)
