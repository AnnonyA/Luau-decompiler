local function reduce(values, initial, one, prior, observe)
    local accumulated, cursor = initial, one()
    if accumulated == nil then
        accumulated = values[1]
        cursor = 2
    end
    local function sample()
        return accumulated, nil
    end
    for index = cursor, #values do
        accumulated = prior(accumulated, values[index], index)
    end
    observe(sample)
    return sample()
end
return reduce
