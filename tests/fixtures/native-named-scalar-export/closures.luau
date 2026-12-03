local function enabled()
    return 19, nil, "enabled"
end
local function disabled()
    return false
end
local function passThrough(...)
    return ...
end
return { enabled = enabled, disabled = disabled, passThrough = passThrough }
