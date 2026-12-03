local function capture(values)
    local callbacks = {}
    for index = 1, #values do
        table.insert(callbacks, function() return index, values[index], nil end)
    end
    for index, value in ipairs(values) do
        table.insert(callbacks, function() return index, value, nil end)
    end
    for index = 1, #values do
        table.insert(callbacks, function() return index, values[index], nil end)
    end
    return callbacks
end
return capture
