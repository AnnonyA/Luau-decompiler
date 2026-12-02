local function first()
    return true
end
local function second()
end
local function third(...)
    return ...
end
return {first = first, second = second, third = third}
