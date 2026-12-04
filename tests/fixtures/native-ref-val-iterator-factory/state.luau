local function sequence(limit)
    local count = 4
    return function(state, control)
        count += 1
        if count <= limit then
            return count, state, count * 2
        end
    end, "bound", 4
end

for number, middle, final in sequence(7) do
    print("trip", number, middle, final)
end
