local function shared(limit)
    local out = {}
    local value = "before"
    for i = 1, limit do
        value = ("AA"):lower()
        out[i] = function(delta, ...)
            value ..= delta
            return value, i, ...
        end
        value ..= tostring(i)
    end
    local before = value
    if out[1] then
        local first, index, hole, last = out[1]("x", nil, 7)
        local second = out[2]("y")
        print(before, first, index, hole, last, second, value, out[1] == out[2])
    else
        print(before)
    end
end
local function separate()
    local out = {}
    for i = 1, 2 do
        local copy = i
        out[i] = function(delta)
            copy += delta
            return copy
        end
        copy += 10
    end
    print(out[1](1), out[2](1), out[1](1), out[1] == out[2])
end
shared(0)
shared(2)
separate()
