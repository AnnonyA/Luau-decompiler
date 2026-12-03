local function make(object)
    setmetatable(object, {
        __index=function(_,key)
            return key .. ":" .. debug.info(1,"n")
        end,
        __newindex=function(self,key,value)
            rawset(self,"written",key .. ":" .. tostring(value) .. ":" .. debug.info(1,"n"))
        end,
    })
    return object
end
return make
