local ONE = 1
local ZERO = 0
local function log(ok)
    print("check", ok)
end

local function checkChoice(choose, callback, expected)
    log((if choose then callback(ONE) else callback(ZERO)) == expected)
end

local function callback(n)
    print("branch", n)
    return n, nil, "extra"
end

checkChoice(true, callback, 1)
checkChoice(false, callback, 2)
