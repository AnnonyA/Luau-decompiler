local input = ...
local total = 0
for k, v in pairs(input) do
    total += #k + v
end
print(total)
