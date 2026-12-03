return function(settings)
    local before = function()
        return settings
    end
    local settings = settings or {}
    local after = function()
        return settings
    end
    return settings, nil, before, after
end
