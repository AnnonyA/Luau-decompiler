local function choose(probe)
    if probe("outer") then
        local slot = 0
        return function(n)
            slot += n
            return slot, nil, "outer"
        end, nil, "outer"
    else
        if probe("inner") then
            local slot = 0
            return function(n)
                slot += n
                return slot, nil, "inner"
            end, nil, "inner"
        elseif probe("third") then
            local slot = 0
            return function(n)
                slot += n
                return slot, nil, "third"
            end, nil, "third"
        else
            local slot = 0
            return function(n)
                slot += n
                return slot, nil, "fallback"
            end, nil, "fallback"
        end
    end
end

for _, mode in {"outer", "inner", "third", "fallback", "throw"} do
    local log = {}
    local function probe(s)
        table.insert(log, s)
        if mode == "throw" and s == "inner" then error("marker") end
        return mode == s
    end
    local ok, f, b, c = pcall(choose, probe)
    print(ok, b, c, table.concat(log, ","))
    if ok then
        local g = choose(function(s) return mode == s end)
        print(f == g)
        print(f(2))
        print(f(3))
        print(g(7))
    else
        print(tostring(f):match("marker"))
    end
end
