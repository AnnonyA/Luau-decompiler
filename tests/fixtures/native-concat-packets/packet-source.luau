local trace = {}
local meta = {
    __concat = function(a, b)
        table.insert(trace, typeof(a) .. "," .. typeof(b))
        return "combined"
    end,
}
local function grouped(a, b, c)
    return a .. (b .. c)
end
local function flat(a, b, c)
    return a .. b .. c
end
local obj = setmetatable({}, meta)
print(grouped(obj, obj, obj), flat(obj, obj, obj), table.concat(trace, "|"))
