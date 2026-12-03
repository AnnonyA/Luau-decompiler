local array = {}
local table_insert = table.insert
table_insert(array, "initial")
table_insert(array, "next")
return array[1], nil, array[2]
