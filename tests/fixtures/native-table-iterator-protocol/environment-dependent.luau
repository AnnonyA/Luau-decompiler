local items = { 1, 2, nil, 4 }
local sum = 3
for _, item in pairs(items) do
    sum += item
end
return sum
