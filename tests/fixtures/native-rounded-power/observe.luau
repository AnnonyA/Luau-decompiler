local value = math.clamp(2.5, -4, 4)
print("before", value)
value = (-(value / math.pi)) ^ 3
local calls = 0
local obj = setmetatable({}, {__pow = function(_, exponent)
    calls += 1
    return exponent + calls
end})
local result = obj ^ 3
print(string.format("%.17g", value), result, calls)
