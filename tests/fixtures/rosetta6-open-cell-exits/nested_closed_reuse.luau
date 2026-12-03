local saved = {}
for a = 1, 3 do
    do
        local count = a * 10
        for j = 2, a do
            local snapshot = j
            saved[#saved + 1] = function(d)
                count += d
                return count, snapshot
            end
        end
        if a == 2 then continue end
    end
    local count = a * 100
    count += 1000
    saved[#saved + 1] = function(d)
        count -= d
        return count, 0
    end
end
for _, f in saved do print(f(1), f(2)) end
