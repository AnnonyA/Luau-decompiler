local counter = 0
local function first()
    return true
end
local function second()
end
local function third(...)
    counter += 1
    return ...
end
return {first = first, second = second, third = third}
