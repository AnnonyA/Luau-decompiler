local function duplicateMap(dictionary)
    local out = {}
    for key, value in pairs(dictionary) do
        out[key] = value
    end
    return out
end
return duplicateMap
