local flag = acquire()
local printer = {read = function(...) return flag + select("#", ...) end}
out("captured", ("abc"):upper(), printer.read, printer.read("%d",1), 1)
