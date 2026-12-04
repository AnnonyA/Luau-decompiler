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
        if mode < 0 then
            return -2, nil, false
        end
        if mode == OUTPUT then
            return calls, nil, true
        end
        return -1, nil, false
    end
    return worker
end

local function drive(callback)
    local first, empty, flag = callback(OUTPUT)
    local nextValue = callback(RESET)
    return first, empty, nextValue, flag
end

local one, two = makeWorker(), makeWorker()
print(one ~= two, drive(one))
print(drive(two))
print(one(5))
print(one(-1))
