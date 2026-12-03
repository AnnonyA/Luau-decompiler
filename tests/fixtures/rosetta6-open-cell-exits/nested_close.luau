local saved = {}
for i = 1, 4 do
    local shared = i * 10
    for j = 1, 3 do
        local own = j
        saved[#saved + 1] = function(d)
            own += d
            shared += d
            return own, shared
        end
        if j == 2 and i % 2 == 0 then break end
        if (i + j) % 3 == 0 then continue end
        own += 100
    end
    if i == 3 then continue end
    shared += 1000
end
for _,f in saved do print(f(1)) end
