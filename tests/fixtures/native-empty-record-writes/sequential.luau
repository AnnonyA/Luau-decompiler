local trace = ""
local function tap(tag, v)
    trace ..= tag
    return v, 999
end
local record = {}
record[tap("K", "key")] = tap("V", 8)
local a = tap("A", 3)
record.x = tap("X", a); record.y = tap("Y", record.x)
print(record.key, record.x, record.y, trace)
