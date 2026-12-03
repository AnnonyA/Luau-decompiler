local saved = {}
local n = 0
repeat
    local cell = n * 2
    saved[#saved + 1] = function(d)
        cell += d
        return cell
    end
    n += 1
until cell >= 4
local cell = n
cell += 1000
print("outside", cell)
for _, f in saved do print(f(1)) end
