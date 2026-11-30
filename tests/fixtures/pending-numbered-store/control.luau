local value = 9
local function live() return value end
value += 1
local mixed = { label = "later", [2] = value }
print(mixed[2], mixed.label, live())
