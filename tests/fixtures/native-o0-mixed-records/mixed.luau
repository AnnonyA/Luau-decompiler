local ops = {walk = function() return debug.info(1, "n") end, max = math.max}
out("records", ops.walk(), ops.max(1,2))
