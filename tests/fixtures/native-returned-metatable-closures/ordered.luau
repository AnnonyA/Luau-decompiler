local function factory(name, fn)
    local current = name
    local function getName()
        local before = current
        current ..= ":after"
        observe(before)
        return before
    end
    return setmetatable({name=getName()}, {
        __call = function(self, ...)
            return fn(current, self.name, ...)
        end,
    })
end
return factory
