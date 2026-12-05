local function range(limit)
    local index = 0
    return function()
        index += 1
        if index <= limit then return index, index * index, nil end
        return nil
    end
end
local first = 0
for k, v, missing in range(3) do
    assert(missing == nil)
    first += k + v
end
local second = 0
for k, v, missing in range(2) do
    assert(missing == nil)
    second += k + v
end
assert(first == 20 and second == 8)
print(first, second)
