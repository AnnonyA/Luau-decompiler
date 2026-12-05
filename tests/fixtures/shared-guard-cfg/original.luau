local function run(a, b, c, needle, observe, packet)
    if a == needle or b == needle or c == needle then
        for i = 1, 2 do
            for j = 1, 2 do
                observe(i, j)
            end
        end
    end
    return packet()
end

local function drive(match, fail)
    local trace = {}
    local mt = {__eq = function(left, right)
        table.insert(trace, left.tag)
        if fail == left.tag then error("stop:" .. left.tag) end
        return left.tag == match and right.tag == "needle"
    end}
    local function value(tag)
        return setmetatable({tag = tag}, mt)
    end
    local function observe(i, j)
        table.insert(trace, tostring(i) .. ":" .. tostring(j))
    end
    local function packet()
        return "first", nil, #trace
    end
    local function report(ok, ...)
        if ok then
            print(ok, select("#", ...), (...), table.concat(trace, ","))
        else
            print(ok, select("#", ...), tostring((...)):match("stop:%a"), table.concat(trace, ","))
        end
    end
    report(pcall(run, value("a"), value("b"), value("c"), value("needle"), observe, packet))
end
drive("a", "b")
drive("b", "c")
drive("c", nil)
drive("-", nil)
drive("-", "c")
