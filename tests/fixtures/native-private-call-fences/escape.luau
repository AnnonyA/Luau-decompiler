local function pick(x)
    return debug.info(1, "n"), x + 1
end
local a, x = (true and pick)(1)
local b, y = (true and pick)(2)
local c, z = (true and pick)(3)
print(a, b, c, x, y, z, debug.info(pick, "a"))
