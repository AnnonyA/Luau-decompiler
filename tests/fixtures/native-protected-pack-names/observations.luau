local function counted(status,...)
    return status, select("#",...), { ... }
end
local function shifted(status,...)
    return status, select("#",...) + 1, { ... }
end
local function protective(callback,handler,...)
    return counted(xpcall(callback,handler,...))
end
local function unrelated(callback,handler,...)
    return shifted(xpcall(callback,handler,...))
end
local function invoke(callback,handler,...)
    local passed,total,payload = protective(callback,handler,...)
    if passed then
        return unpack(payload,1,total)
    end
    return nil,payload[1],nil
end
local function independent(callback,handler,...)
    local passed,total,payload = unrelated(callback,handler,...)
    if passed then
        return unpack(payload,1,total)
    end
    return nil,payload[1],nil
end
return invoke,independent
