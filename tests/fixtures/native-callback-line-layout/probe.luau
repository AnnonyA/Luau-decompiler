local function observe(tag, callback)
    local ok, value = pcall(callback)
    print(tag, ok, value)
end

observe("first", function()
    return (nil).foo
end)


-- The native PC positions remember this gap.
observe("middle", function()
    return 19 + nil
end)
local t = {}; observe("last", function()
    return t.field.missing
end)
