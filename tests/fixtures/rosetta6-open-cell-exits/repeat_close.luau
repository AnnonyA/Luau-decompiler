local saved = {}
local n = 0
repeat
    local r = n * 2
    saved[#saved + 1] = function(d)
        r += d or 1
        return r
    end
    n += 1
until r >= 4 and (function()
    r += 1000
    return true
end)()
for _,f in saved do print(f(1)) end
