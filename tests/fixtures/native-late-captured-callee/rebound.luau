local ONE = 1
local ZERO = 0
local log = function(ok)
    print("early", ok)
end

local function checkChoice(choose, callback, expected)
    local pick
    if choose then
        pick = callback(ONE)
    else
        pick = callback(ZERO)
    end
    log(pick == expected)
end

local function callback(n)
    print("branch", n)
    log = function(ok) print("late", ok) end
    return n, nil, "extra"
end

checkChoice(true, callback, 1)
checkChoice(false, callback, 2)
