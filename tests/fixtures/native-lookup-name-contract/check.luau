local cache = {}
local API = {}
function API.GetService(serviceName)
    local existing = cache[serviceName]
    if existing then return existing end
    assert(type(serviceName) == "string", `ServiceName must be a string; got {type(serviceName)}`)
    return serviceName
end
function API.GetController(handle)
    local existing = cache[handle]
    if existing then return existing end
    assert(type(handle) == "string", `ControllerName must be a string; got {type(existing)}`)
    return handle
end
function API.GetObject(selector)
    local existing = cache[selector]
    if existing then return existing end
    assert(type(selector) == "string", `ServiceName must be a string; got {type(selector)}`)
    return selector
end
function API.GetAdmin(code)
    local existing = cache[code]
    if existing then return existing end
    assert(type(code) == "string", ("AdminName must be a string; got %*"):format((type(code))))
    return code
end
return API
