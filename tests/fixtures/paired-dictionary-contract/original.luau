local function join<K, V>(keys: { K }, values: { V }): { [K]: V }
    local count = #keys
    local result = {}
    for index = 1, count do
        result[keys[index]] = values[index]
    end
    return result
end
return join
