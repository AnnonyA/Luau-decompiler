local markers = {}
local label = {
    __tostring = function(self)
        return self.name
    end,
}
setmetatable(markers, {
    __index = function(_self, key)
        local object = setmetatable({name = key}, label)
        markers[key] = object
        return object
    end,
})
return markers
