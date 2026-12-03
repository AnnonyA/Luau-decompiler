local function make(object)
    local function reader(_,key)
        return key .. ":" .. debug.info(1,"n")
    end
    local function writer(self,key,value)
        rawset(self,"written",key .. ":" .. tostring(value) .. ":" .. debug.info(1,"n"))
    end
    setmetatable(object, {__index=reader,__newindex=writer})
    return object
end
return make
