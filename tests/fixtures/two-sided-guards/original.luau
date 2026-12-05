local function exercise(a, b, c, d, marker, n, first, second, note)
    local low, high = first, second
    if (a == marker or b == marker) and (c == marker or d == marker) then
        for i = 1, n do
            if i % 2 == 0 then low += i else high -= i end
            note("hit", low, high)
        end
    else
        for j = 1, n do
            if j % 2 == 1 then low -= j else high += j end
            note("miss", low, high)
        end
    end
    return low, nil, high
end
local function run(bits, raiseAt, n)
    local log = {}
    local mt = {__eq = function(a, _b)
        table.insert(log, a.tag)
        if a.tag == raiseAt then error("stop:" .. a.tag) end
        return a.result
    end}
    local a = setmetatable({tag = "a", result = bits[1]}, mt)
    local b = setmetatable({tag = "b", result = bits[2]}, mt)
    local c = setmetatable({tag = "c", result = bits[3]}, mt)
    local d = setmetatable({tag = "d", result = bits[4]}, mt)
    local marker = setmetatable({}, mt)
    local function note(kind, low, high)
        table.insert(log, kind .. ":" .. tostring(low) .. ":" .. tostring(high))
    end
    local ok, low, hole, high = pcall(exercise, a, b, c, d, marker, n, 10, 20, note)
    if ok then
        print(ok, low, hole, high, table.concat(log, ","))
    else
        print(ok, tostring(low):match("stop:%a"), table.concat(log, ","))
    end
end
run({true, false, true, false}, "b", 3)
run({false, true, false, true}, nil, 4)
run({false, false, true, true}, "c", 2)
run({true, false, false, false}, nil, 1)
run({true, false, false, true}, "d", 5)
run({true, true, true, true}, nil, 0)
