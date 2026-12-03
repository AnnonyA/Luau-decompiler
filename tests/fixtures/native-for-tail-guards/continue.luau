local function filter(values, excluded)
    local output = {}
    for index, value in ipairs(values) do
        if excluded[index] then
            continue
        end
        table.insert(output, value)
    end
    return output
end
return filter
