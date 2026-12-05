local record = {greet = function(self) return self.name, nil, self.rank, nil end, name = "alpha", rank = 9}
local other = {greet = function(self) return self.name, nil, self.rank, nil end, name = "alpha", rank = 9}
local meta = {}
meta.__index = record
local child = setmetatable({}, meta)
local a = table.pack(child:greet())
print(a.n, a[1], a[2], a[3], a[4], child.greet == record.greet, child.greet == other.greet)
print(debug.info(record.greet, "n"), debug.info(other.greet, "n"))
for k in pairs(record) do print("field", k) end

local count = 0
local function label()
    count += 1
    return "dynamic"
end
local dynamic = {call = function() return count end, name = label()}
print(dynamic.call(), dynamic.name)
local tail = {close = function() return 17 end}
tail.after = "separate"
print(tail.close(), tail.after)
