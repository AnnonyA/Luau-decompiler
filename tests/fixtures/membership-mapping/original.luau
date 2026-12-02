local function mapMembers<T, U>(set: { [T]: any }, mapper: (T, { [T]: any }) -> U?): { [U]: boolean }
    local result = {}
    for key, _ in pairs(set) do
        local mappedKey = mapper(key, set)
        if mappedKey ~= nil then
            result[mappedKey] = true
        end
    end
    return result
end
return mapMembers
