local function find(items, other, needle, start)
    local size = #other
    start = if type(start) == "number" then if start < 1 then size + start else start else 1
    return table.find(items, needle, start)
end
return find
