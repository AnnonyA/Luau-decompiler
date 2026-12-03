local function build(list, limit, reject)
    local active = false
    local function sweep()
        for _, item in ipairs(list) do
            item:cancel()
        end
    end
    local function shared(...)
        if limit == nil or #list - 1 < limit then
            sweep()
            active = true
            reject(...)
        end
    end
    local function separate(...)
        if limit == nil then
            sweep()
            active = true
            reject(...)
        elseif #list - 1 < limit then
            sweep()
            active = true
            reject(...)
        end
    end
    return shared,separate,function() return active end
end
return build
