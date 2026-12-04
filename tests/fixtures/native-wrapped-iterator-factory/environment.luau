print("debug available", type(debug.info(1, "s")))
local function range(limit, step)
    return coroutine.wrap(function()
        for value = 1, limit, step do
            coroutine.yield(value, nil, value * 2)
        end
    end)
end

local function evens(iterator)
    return coroutine.wrap(function()
        for value in iterator do
            if value % 2 == 0 then
                coroutine.yield(value, nil, value * 3)
            end
        end
    end)
end

local first, spare, tail = range(7, 3)
for value, hole, third in first, spare, tail do
    print("range", value, hole, third)
end
local iterator = range(4, 1)
local second, spare2, tail2 = evens(iterator)
for value, hole, third in second, spare2, tail2 do
    print("even", value, hole, third)
end
