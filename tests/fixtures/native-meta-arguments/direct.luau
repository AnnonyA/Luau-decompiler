local function make(label, callback)
    return setmetatable({label = label}, {
        __call = function(self, ...)
            return callback(self, label, ...)
        end,
    })
end
return make
