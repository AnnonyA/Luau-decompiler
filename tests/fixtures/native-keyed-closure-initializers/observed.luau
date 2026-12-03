local markers = {}
local label = {__tostring = 0}
observe(label)
function label.__tostring(self)
    return self.name
end
setmetatable(markers, {
    __index = function(_self, key)
        local object = setmetatable({name = key}, label)
        markers[key] = object
        return object
    end,
})
return markers
