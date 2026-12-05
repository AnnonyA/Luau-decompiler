local flags = { primary = false, secondary = true }
local records = {}
records.yes = "green"
records.no = "red"
local layer = { get = function(_, key)
    return { matched = key == "alpha" }
end }
local function choose()
    if flags.primary then return records.yes end
    if flags.secondary then
        local item = layer:get("alpha")
        if item and item.matched then return records.yes end
    end
    return records.no
end
function collectPacket(label, ...)
    return label, select("#", ...), ...
end
function makePacket(value)
    print("arg", value)
    return nil, value, nil
end
local function format(value)
    return collectPacket(choose(), makePacket(value))
end
print(format(7))
flags.secondary = false
print(format(8))
flags.primary = true
print(format(9))
