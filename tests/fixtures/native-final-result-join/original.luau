local function updateResult(result, key, replace, fallback, override)
    if result[key] then
        if replace then
            result[key] = replace(result[key], key)
        end
    elseif fallback then
        result[key] = fallback(key)
    end
    return result
end
local function distinctResult(result, key, replace, fallback, override)
    if result[key] then
        if replace then
            result[key] = replace(result[key], key)
            return override
        end
    elseif fallback then
        result[key] = fallback(key)
    end
    return result
end
local function explicitResult(result, key, replace, fallback)
    if result[key] then
        if replace then
            result[key] = replace(result[key], key)
            return result
        end
    elseif fallback then
        result[key] = fallback(key)
    end
    return result
end
return { update=updateResult, distinct=distinctResult, explicit=explicitResult }
