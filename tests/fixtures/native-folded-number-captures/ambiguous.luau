local sideEffects = 0
local recv = setmetatable({}, { __index = function(_, k)
    sideEffects += 1
    return k == "walk" and 16 or 17
end })
local WALK, RUN = recv.walk, 28
local active = false

local function setSpeed(flag: boolean)
    active = flag
    return active, if active then RUN else WALK, 28, nil
end
local before = sideEffects
print(before, setSpeed(true))
print(sideEffects, setSpeed(false))
