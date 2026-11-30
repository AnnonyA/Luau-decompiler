-- Shared closing state, observable length check before each iteration, and
-- capture/arity observations after both the continue and ordinary paths.
local function check(limit, halt)
    local log = ""
    local state = setmetatable({}, { __len = function()
        log ..= "L"
        return limit
    end })
    local function read()
        return log
    end
    local i = 1
    while i <= #state do
        if i % 2 == 0 then
            log ..= "c"
            i += 1
            continue
        end
        log ..= "b"
        if i == halt then break end
        i += 1
    end
    return read(), nil, i
end
print(check(0, 99))
print(check(4, 99))
print(check(6, 3))
