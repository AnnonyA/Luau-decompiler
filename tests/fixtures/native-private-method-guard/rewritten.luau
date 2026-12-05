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
local function format(xs)
    return string.format("%s:%s", choose(), table.concat(xs, ","))
end
print(format({"first", "second"}))
layer.get = function()
    return { matched = false }
end
print(format({"third"}))
flags.primary = true
print(format({}))
