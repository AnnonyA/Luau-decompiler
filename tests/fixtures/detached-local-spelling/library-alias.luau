local source = ...
local table_insert = math.abs(source)
print(table_insert)
local store = table.insert
local values = {}
store(values, "entry")
print(values[1], table_insert)
return values
