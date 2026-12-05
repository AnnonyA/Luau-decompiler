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
    ["table"] = function(value) return 50 end,
    ["table"] = function(value)
        local count, child = 0, nil
        for key, item in each(value) do
            count += 1
            child = serialize(key) .. "=" .. serialize(item)
        end
        return count, nil, child
    end,
}
setmetatable(dispatch, {__index = function(_, key) error("unknown " .. key) end})
serialize = function(value)
    return dispatch[type(value)](value)
end
print(dispatch.boolean == dispatch["nil"], serialize(false))
print(dispatch["table"]({item = "x"}))
