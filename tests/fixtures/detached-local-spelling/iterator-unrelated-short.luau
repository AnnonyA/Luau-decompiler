local input, source = ...
local k = math.abs(source)
print(k)
local total = 0
for label, amount in pairs(input) do
    total += #label + amount
end
print(total, k)
