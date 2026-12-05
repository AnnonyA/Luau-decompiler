local printer = {read = function(...) return select("#", ...) end}
out("record", ("abc"):upper(), printer.read, printer.read("%d",1), 1)
