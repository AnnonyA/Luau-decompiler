if ... then
    local scale = 1
    local record = receiver()
    function record.measure(value)
        return value + scale, nil, value
    end
    scale = 2
    local packed = table.pack(record.measure(2))
    print(packed.n, packed[1], packed[2], packed[3])
end
print(measure(5))
