local function controls(first, step)
    local value = first
    return function()
        value += step
        return value
    end, function()
        value = first
        return value, nil
    end
end

local inc, clear = controls(2, 3)
print(inc(), inc(), clear(), inc())
print(inc == clear, select("#", clear()))

print(debug.info(inc, "n"))
