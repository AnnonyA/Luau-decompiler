local RESET = 0
local OUTPUT = 3

local function makeWorker()
    local calls = 0
    local function worker(mode)
        calls += 1
        if mode == RESET then
            local previous = calls
            calls = 0
            return previous, nil, false
        end
        if mode == OUTPUT then
            return calls, nil, true
        end
        return -1, nil, false
    end
    return worker
end

local function drive(callback, other)
    local first, empty, flag = callback(OUTPUT)
    other(3)
    local nextValue = callback(RESET)
    return first, empty, nextValue, flag
end

local one, two = makeWorker(), makeWorker()
print(one ~= two, drive(one, print))
print(drive(two, print))
print(one(5))
