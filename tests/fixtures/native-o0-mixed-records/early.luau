local function walk() return debug.info(1, "n") end
local ops = {walk = walk, max = math.max}
out("records", ops.walk(), ops.max(1,2))
