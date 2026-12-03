local function filter(values, excluded)
    local output = {}
    for index, value in ipairs(values) do
        if not excluded[index] then
            table.insert(output, value)
        end
    end
    return output
end
return filter
