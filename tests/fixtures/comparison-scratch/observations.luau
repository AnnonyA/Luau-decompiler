local events = {}
local function compare(left, right)
    if typeof(left) ~= typeof(right) then return false end
    for key, value in pairs(left) do
        if value ~= right[key] then return false end
    end
    return true
end
local function keep(left, right)
    local value = typeof(left)
    if value ~= typeof(right) then return false end
    for key, value in pairs(left) do
        if value ~= right[key] then return false end
    end
    return true
end
getfenv()["typeof"] = function(input)
    table.insert(events, input.id)
    return input.category, "wide", nil, "extra"
end
local a = {id=1,category="yes"}
local b = {id=1,category="yes"}
local c = {id=3,category="no"}
print(compare(a,b),compare(a,c),keep(a,b),keep(c,b))
print(table.concat(events, ","))
