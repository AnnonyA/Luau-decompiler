local function observe(label, callback)
    local results = {pcall(callback)}
    for i, value in ipairs(results) do
        results[i] = tostring(value):gsub("^.-:%d+: ", "")
    end
    print(label, table.concat(results, " | "))
end

local number, text, absent = 1, "s", nil
local another = 1
local tableValue = {}
observe("left subtract", function()
    return number + absent
end)
observe("right multiply", function()
    return absent * number
end)
observe("less", function()
    return number < absent and another < absent
end)
observe("greater", function()
    return number > text
end)
observe("table bound", function()
    return tableValue <= number
end)
observe("concat", function()
    return text .. tableValue
end)
observe("nil field", function()
    return absent.field
end)
