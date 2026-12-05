local function sequence(maximum)
    local i = 0
    return function()
        i += 1
        if i <= maximum then return i, i * i end
        return nil
    end
end
local acc = {}
for index, value in sequence(3) do
    acc[index] = value
end
assert(acc[1] == 1 and acc[2] == 4 and acc[3] == 9 and #acc == 3)
print(acc[1], acc[2], acc[3])
