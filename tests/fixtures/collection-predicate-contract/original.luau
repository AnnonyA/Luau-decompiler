local function someValue(array, test)
    for index, value in ipairs(array) do
        if test(value, index, array) then return true end
    end
    return false
end
return someValue
