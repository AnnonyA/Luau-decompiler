local child = {}
child.first = 1
local parent = { child = child }
child.second = false
return parent
