local old
do
    local n = 3
    old = function()
        n += 1
        return n, nil
    end
end
local n = 7
local inside, missing = old()
print(n, inside, missing, n)
local a, b, c = n, old(), n
print(a, b, c)
