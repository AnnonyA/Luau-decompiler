local function getResponseByName(owner, name)
    local response = owner.responses[name]
    if not response then
        error(("Unknown response: %s (%s)"):format(name, type(name)))
    end
    return response
end
local function getResponseByKey(owner, key)
    local answer = owner.responses[key]
    if not answer then
        error(("Unknown response: %s (%s)"):format(key, type(key)))
    end
    return answer
end
local function getResponseByAlias(owner, alias)
    local landing = owner.responses[alias]
    if not landing then
        error(("Unknown response: %s (%s)"):format(alias, type(owner)))
    end
    return landing
end
return getResponseByName, getResponseByKey, getResponseByAlias
