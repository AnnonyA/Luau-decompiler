local function findKey(t, want)
    local key = nil
    for k,v in t do
        if v == want then
            key = k
            break
        end
    end
    if key ~= nil then
        return "found " .. key
    end
    return "none"
end
local first = findKey({"alpha","beta"},"beta")
local second = findKey({"alpha","beta"},"not there")
return first, second, findKey, nil
