local Package = {}
local probe, initial = ...
probe("before", Package)
local function copy(...)
    return ...
end
local function snapshot()
    probe("snapshot")
    return initial
end
local function replace(value)
    local old = initial
    initial = value
    return old, nil, initial, nil
end
Package.copy = copy
Package.snapshot = snapshot
Package.replace = replace
return Package
