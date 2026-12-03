local function prepare(read, nilMarker)
    local entries = {}
    local function observe(key, name)
        local entry = entries[key]
        if entry then
            local old = entry[name]
            if old == nilMarker then
                return true, nil
            end
            if old ~= nil then
                return true, old
            end
            local value = read(key)
            local ok, observed = pcall(function()
                return value[name]
            end)
            value:dispose()
            if ok then
                if observed == nil then
                    entry[name] = nilMarker
                else
                    entry[name] = observed
                end
            end
            return ok, observed
        end
        entry = {}
        entries[key] = entry
        local value = read(key)
        local ok, observed = pcall(function()
            return value[name]
        end)
        value:dispose()
        if ok then
            if observed == nil then
                entry[name] = nilMarker
            else
                entry[name] = observed
            end
        end
        return ok, observed
    end
    return observe
end
return prepare
