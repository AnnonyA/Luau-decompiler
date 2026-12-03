local function factory()
    local value = 0
    return function()
        value += 1
        return value
    end
end
local a = factory()
local b = factory()
print(a(), a(), b(), a == b, a())
