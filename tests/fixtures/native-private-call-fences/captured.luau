local function make()
    local function pick()
        return debug.info(1, "n")
    end
    return function()
        local a = (true and pick)()
        local b = (true and pick)()
        local c = (true and pick)()
        return a, b, c
    end
end
local a = (true and make)()
local b = (true and make)()
print(a == b, a(), b())
