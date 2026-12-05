local child, base = ...
local greet = child:greet()
local match = child.greet == base.greet
out("report", greet, match, getmetatable(child) == base)
