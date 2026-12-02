local function forward(sample: string, ...)
    local values = table.pack(...)
    if sample == "raw" then
        return table.unpack(values, 1, values.n)
    end

    return sample, table.unpack(values, 1, values.n)
end

local direct = table.pack(forward("raw", false, nil, 17, nil))
local labeled = table.pack(forward("tag", false, nil, 17, nil))
print(direct.n, direct[1], direct[2], direct[3], direct[4])
print(labeled.n, labeled[1], labeled[2], labeled[3], labeled[4], labeled[5])
