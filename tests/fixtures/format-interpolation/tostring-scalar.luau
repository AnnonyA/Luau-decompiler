local function adjusted(value)
    local formatted = ("fixed%%:%*"):format((tostring(value)))
    return formatted
end
local function pair(left, right)
    local formatted = ("pair%%:%*:%*"):format(tostring(left), (tostring(right)))
    return formatted
end
local function open(value)
    local converter = getfenv().tostring
    local formatted = ("open%%:%*"):format(converter(value))
    return formatted
end
local function shadowed()
    local function tostring()
        return "literal%value"
    end
    local formatted = ("shadow%%:%*"):format((tostring()))
    return formatted
end
local trace = {}
local wrap = setmetatable({}, {__tostring = function()
    table.insert(trace, "metamethod")
    return "table%"
end})
print(adjusted(wrap), #trace)
if replace_format then
    local standardFormat = string.format
    local env = getfenv(adjusted)
    local standardToString = env.tostring
    env.tostring = function(value)
        table.insert(trace, "replacement")
        return value, nil, 37, nil
    end
    replace_format(function(format, ...)
        print("fmt", format, select("#", ...), ...)
        return "formatted", nil, 17
    end)
    print("adjusted", adjusted("A%"), "open", open("B%"), "shadow", shadowed(), "pair", pair("L%", "R%"))
    print(table.concat(trace, ";"))
    replace_format(standardFormat)
    env.tostring = standardToString
end
