local Module = {version = 1}
local current = nil
function Module.swap(nextProvider)
    local old = current
    if old ~= nil then old.stop() end
    current = nextProvider
    if nextProvider ~= nil then nextProvider.start() end
    return old
end
function Module.peek()
    return current
end
return Module
