local total = 1
local function shift(step)
    total += step
    return total
end
shift(2)
shift(3)
local observed = total
shift(4)
return observed, total, shift, nil
