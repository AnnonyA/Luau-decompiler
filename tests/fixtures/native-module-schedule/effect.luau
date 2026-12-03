local Module = {}
Module.version = 1
local callbacks = {}
local current = nil
local counter = 0
function Module.set(value)
    local old = current
    current = value
    counter += 1
    return old, counter
end
observe(Module)
function Module.get()
    return current, counter
end
function Module.bind(key, callback)
    callbacks[key] = callback
end
function Module.notify(key)
    return callbacks[key](current, nil, counter, nil)
end
return Module
