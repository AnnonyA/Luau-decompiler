local function make(label, callback)
    local result = {label = label}
    local meta = {
        __call = function(self, ...)
            return callback(self, label, ...)
        end,
    }
    return setmetatable(result, meta)
end
return make
