if ... then
    local function measure(value)
        return value + 1, nil, value
    end
    local packed = table.pack(measure(2))
    print(packed.n, packed[1], packed[2], packed[3])
end
print(measure(5))
