local function scalar(value)
    local i = math.abs(value)
    print(i)
    return i
end
local stop = ...
local total = 0
for step = 1, stop do
    total += step * 3
end
print(total)
return scalar
