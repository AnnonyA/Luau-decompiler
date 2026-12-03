local function create()
    local seen = {}
    local token = newproxy(true)
    local meta = getmetatable(token)
    local function current()
        table.insert(seen,"receiver")
        return meta
    end
    current().__tostring = function()
        table.insert(seen,"call")
        return "token"
    end
    current()["end"] = function()
        return "reserved"
    end
    local fields = {
        named = function() return "named" end,
        ["unnamed"] = function() return "unnamed" end,
    }
    return token, meta, fields, seen
end
return create
