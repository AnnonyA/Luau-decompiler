local function builder(target)
    local count = 0
    local function wrap(callback)
        return function(...)
            count += 1
            local n, variable = debug.info(1, "a")
            return callback(count, n, variable, ...)
        end
    end
    local one = wrap(target)
    local two = wrap(target)
    count += 10
    local other = 20
    local distinct = function(...)
        other += 1
        local n, variable = debug.info(1, "a")
        return target(other, n, variable, ...)
    end
    return one, two, distinct
end
local function inspect(...)
    return select("#", ...), ...
end
local functions = { builder }
local run = rawget(functions, 1)
local a, b, c = run(inspect)
print(a("first", nil, "last", nil))
print(b("second", nil, "last", nil))
print(c("third", nil, "last", nil))
print(a("fourth", nil, "last", nil))
