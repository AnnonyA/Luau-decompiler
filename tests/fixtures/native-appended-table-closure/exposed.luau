local stringify, each = tostring, pairs
local serialize
local dispatch = {
    boolean = stringify,
    ["nil"] = stringify,
    ["string"] = function(value)
        return string.format("%q", value)
    end,
    ["number"] = function(value)
        return stringify(value)
    end,

}
setmetatable(dispatch, {__newindex = function(target, key, value)
    print("write", key)
    rawset(target, key, value)
end})
dispatch["table"] = function(value)
        local count, child = 0, nil
        for key, item in each(value) do
            count += 1
            child = serialize(key) .. "=" .. serialize(item)
        end
        return count, nil, child
    end
serialize = function(value)
    return dispatch[type(value)](value)
end
print(dispatch.boolean == dispatch["nil"], serialize(false))
print(dispatch["table"]({item = "x"}))
