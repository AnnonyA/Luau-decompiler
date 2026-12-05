local function make(keep)
    local store = {}
    local proxy = setmetatable({}, {
        __index = function(_, key) return "missing:" .. tostring(key) end,
        __newindex = function(_, key, value) rawset(store, key, value) end,
    })
    if keep then return proxy, nil, store, nil end
    return proxy, nil, nil, nil
end
return make
