local function copyExcept(dictionary, ignored)
    local result = {}
    for key, value in pairs(dictionary) do
        if not ignored[value] then
            result[key] = value
        end
    end
    return result
end
return copyExcept
