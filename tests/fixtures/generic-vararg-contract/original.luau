local function appendItems(array, copy, ...)
    if not copy then return array end
    local output = {}
    for index = 1, #array do table.insert(output, array[index]) end
    for _, value in ipairs({ ... }) do table.insert(output, value) end
    return output
end
return appendItems
