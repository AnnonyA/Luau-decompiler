local function printKeys(value)
    for key in value do print(key) end
end
printKeys({items = {"x", "y"}, hidden = true})
printKeys({hidden = true, items = {"x", "y"}})
