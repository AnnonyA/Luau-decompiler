local saved = {}
local n = 0
while true do
    local cell = n * 2
    if n % 2 == 0 then
        saved[n + 1] = function(delta)
            cell += delta
            return cell
        end
    else
        saved[n + 1] = function(delta)
            cell += delta
            return cell, "odd"
        end
    end
    n += 1
    if cell >= 4 then
        cell += 1000
        print("closing", cell)
        break
    end
end
for _, read in saved do
    print(read(1))
end
