local send = out
local printer = {read = function(...) return select("#", ...) end}
send("record", ("abc"):upper(), printer.read, printer.read("%d",1), 1)
