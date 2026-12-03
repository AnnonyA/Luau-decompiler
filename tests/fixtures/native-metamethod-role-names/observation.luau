local install = setmetatable
local function create(log, token)
    local meta = {
        __index = function(receiver, key)
            log("read", key)
            return receiver.values[key]
        end,
        __newindex = function(receiver, key, value)
            log("write", key)
            rawset(receiver.values, key, value)
        end,
        __tostring = function(self)
            log("string", self.label)
            return self.label
        end,
    }
    return install({values = {known = token}, label = "tracked"}, meta)
end
local function ordinary(log)
    return {
        __index = function(owner, member)
            log("ordinary", member)
            return owner.values[member]
        end,
    }
end
return create, ordinary
