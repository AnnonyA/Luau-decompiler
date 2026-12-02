local function first(...)
    return ...
end
local function second()
    return 42
end
return {first = first, second = second}
