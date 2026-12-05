local function pick(x)
    return debug.info(1, "n"), x + 1
end
local a, x = pick(1)
local b, y = pick(2)
local c, z = pick(3)
print(a, b, c, x, y, z)
