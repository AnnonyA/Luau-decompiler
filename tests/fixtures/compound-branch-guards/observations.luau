local events = {}
local backing = {first = true, second = true, last = false}
local target = setmetatable({}, {__index = function(_, key)
    table.insert(events, key)
    return backing[key]
end})
local function pick(object, flag)
    local choice
    if flag and object.first and object.second then
        choice = "accepted"
    elseif flag and object.first and object.last then
        choice = "second"
    else
        local label = object.fallback
        choice = label or "rejected"
    end
    return choice, nil, #events
end
print(pick(target, true))
backing.second = nil
print(pick(target, true))
print(pick(target, nil))
print(table.concat(events, ","))
local function choose(flag, object, limit)
    if flag or object.first or object < limit then
        return "selected", nil, false
    else
        return nil, "fallback", nil
    end
end
local calls = {}
local function pack(...)
    print(select("#", ...), ...)
end
local meta = {
    __index = function(self, key)
        table.insert(calls, self.name .. key)
        return rawget(self, "value")
    end,
    __lt = function()
        table.insert(calls, "lt")
        return false
    end,
}
local function object(name, value)
    return setmetatable({name = name, value = value}, meta)
end
local left, right = object("L", false), object("R", nil)
pack(choose(true, left, right))
pack(choose(false, object("T", true), right))
pack(choose(nil, left, right))
print(table.concat(calls, ","))

-- Calls into user code must still see the named caller and the same capture.
local order = {}
local function record(tag, ...)
    table.insert(order, tag)
    local caller = debug.info(2, "n")
    return caller, select("#", ...), ...
end
local function read(input, a, b, c)
    return record(input.field, a, b, c)
end
local receiver = setmetatable({}, {__index = function(_, key)
    table.insert(order, key)
    return "tag"
end})
pack(read(receiver, nil, false, nil))
pack(read(receiver, 3, nil))
print(table.concat(order, ","))
