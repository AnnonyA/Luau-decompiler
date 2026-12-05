local function run(a, b, c, throwAt)
    local seen = {}
    local total = 0
    local function probe(value, name)
        table.insert(seen, name)
        if throwAt == name then error("stop:" .. name) end
        return value
    end
    local ok, result = pcall(function()
        if probe(a,"A") or probe(b,"B") or probe(c,"C") then
            for i=1,3 do
                for j=1,2 do
                    total += i * j
                    table.insert(seen, tostring(i) .. ":" .. tostring(j))
                end
            end
        end
        return total
    end)
    print(ok, if ok then result else result:match("stop:%a"), table.concat(seen," "))
    return total, nil, #seen
end
print(select("#",run(true,false,false,"B")))
print(run(false,true,false,"C"))
print(run(false,false,true))
print(run(false,false,false))
print(run(false,false,true,"C"))
