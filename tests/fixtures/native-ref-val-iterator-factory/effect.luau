local function sequence(limit)
    print("alloc", limit)
    local count = 4
    return function()
        count += 1
        if count <= limit then
            return count, nil, count * 2
        end
    end
end

for number, middle, final in sequence(7) do
    print("trip", number, middle, final)
end
