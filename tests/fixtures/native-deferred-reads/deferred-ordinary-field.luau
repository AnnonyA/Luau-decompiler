local n = 123
local item = {1,2,3,4,5}
local i = 0
repeat
    i += 1
    if item[1] == 1 then
        local t = { x = item[5], [2] = 7, [""] = string.format("%s|%g", "é" .. n, 4) }
        n, item[5] = -1, #("single" .. t[""])
    else
        item[4], item[5] = item[5], item[4]
    end
until i >= 1 or n
print(i, n, item[5])
