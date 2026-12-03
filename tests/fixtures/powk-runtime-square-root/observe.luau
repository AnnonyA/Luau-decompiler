local function divide(x)
    return 1 / x
end
local neg = -0
neg ^= 0.5
local pos = 0
pos ^= 0.5
local inf = -1 / 0
local before = inf
inf ^= 0.5
local runtimePositive = 9
runtimePositive ^= 0.5
local events = 0
local p = setmetatable({}, {__pow=function(_, exponent)
    events += 1
    return exponent + 40
end})
p ^= 0.5
print(divide(neg), divide(pos), before, inf ~= inf, runtimePositive, p, events)
