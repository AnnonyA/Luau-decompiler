local MARGIN = 0.125
local LOWER = 0.125

local function between(a, b, notify)
    return a - b > MARGIN and a + b >= LOWER
end

local function verify(label, value)
    print(label, value)
end

verify("edge", between(0.125, 0, verify))
verify("inside", between(0.25, 0, verify))
verify("nan", between(0 / 0, 0, verify))
