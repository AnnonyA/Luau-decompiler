local trace = ""
local function tap(tag, v)
    trace ..= tag
    return v, 999
end
local record = {}
record[tap("K", "key")] = tap("V", 8)
local a, b = tap("A", 3), tap("B", 5)
a, b = tap("B2", b), tap("A2", a)
record.x, record.y = tap("X", a), tap("Y", b)
print(record.key, record.x, record.y, trace, a, b)
