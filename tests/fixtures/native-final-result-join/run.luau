local f = require("./subject")
local seen = {}
local function replace(v,k)
    table.insert(seen, k.."="..v)
    return v+1
end
local function fallback(k)
    table.insert(seen, k)
    return false
end
local value = { one=4, other=false }
local alternate = {}
print(f.update(value,"one",replace,fallback,alternate) == value, value.one)
print(f.update(value,"other",replace,fallback,alternate) == value, value.other)
print(f.distinct(value,"one",replace,fallback,alternate) == alternate, value.one)
print(table.concat(seen,"/"))
