local module = { Value = 9 }
local shared = module
setmetatable(module, {})
local state = 0

function module.update(payload)
    state += payload.Value
    return state, nil, payload.Value
end

function module:query()
    return self.Value, nil, state
end

assert(shared == module)
state = 4
return module
