local function enabled()
    return 19, nil, "enabled"
end
local function disabled()
    return false
end
local count = 0
return {
    enabled = enabled,
    disabled = disabled,
    passThrough = function(...)
        count += 1
        return count, ...
    end,
}
