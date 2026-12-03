local class = {
    kind = "State",
    ready = false,
    handlers = table.freeze({}),
}
local meta = table.freeze({ __index = class })
function class:get()
    return class.kind, self.handlers, self.ready
end
local function build()
    return setmetatable({}, meta)
end
return build
