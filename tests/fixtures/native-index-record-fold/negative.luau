local inner = {ready = true, code = 17}
function inner.visit(self, observe, ...)
    return observe(self, ...)
end
function inner.verify(self) return self.ready, self.code end
local meta = {__index = inner}
return function() return setmetatable({}, meta) end, inner
