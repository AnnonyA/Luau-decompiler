local function factory(name, fn)
    return setmetatable({name=name}, {
        __call = function(self, ...)
            return fn(name, self.name, ...)
        end,
    })
end
return factory
