local function copyExcept(dictionary, ignored)
    local result = {}
    for key, value in pairs(dictionary) do
        if ignored[value] then
            continue
        end
        result[key] = value
    end
    return result
end
return copyExcept
