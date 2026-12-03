local function factory(seed)
    local value = seed
    return function()
        value += 1
        return value
    end
end
local a = factory(0)
local b = factory(9)
print(a(), a(), b(), a == b, a())
