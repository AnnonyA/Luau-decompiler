local items = { 1, 2, nil, 4 }
local sum = 7
for _, item in ipairs(items) do
    sum += item
end
return sum
