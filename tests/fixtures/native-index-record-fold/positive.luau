local meta = {
    __index = {
        ready = true,
        code = 17,
        visit = function(self, observe, ...)
            return observe(self, ...)
        end,
        verify = function(self) return self.ready, self.code end,
    },
}
return function() return setmetatable({}, meta) end
