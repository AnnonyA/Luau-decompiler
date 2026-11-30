local value = 9
local function live() return value end
local mixed = { label = "original", [2] = value }
value += 1
print(mixed[2], mixed.label, live())
