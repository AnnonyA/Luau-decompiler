local function first(...)
    return ...
end
local function second()
    return 42
end
local Export = {first = first, second = second}

return Export
