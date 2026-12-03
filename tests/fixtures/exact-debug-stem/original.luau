local function reduce(values, reducer, initial)
    local result = initial
    local start = 1
    if result == nil then
        result = values[1]
        start = 2
    end
    for index = start, #values do
        result = reducer(result, values[index], index)
    end
    return result, nil
end
return reduce
