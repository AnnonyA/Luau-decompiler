local function wrap(t, label)
    local activeName = label or tostring(t)
    return setmetatable(t, {
        __index = function(_self, key)
            return activeName .. ":" .. key
        end,
        __newindex = function(self, key, value)
            rawset(self, "log", activeName .. ":" .. key .. ":" .. value)
        end,
    })
end
return wrap
