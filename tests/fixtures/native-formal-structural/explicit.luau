local function formal(x: {}, fn: (...any) -> ...any, v: vector, ud: userdata, a: any, n: number?)
    return x, fn, v, ud, a, n
end
local function bare(x: table, fn: (...any) -> ...any, v: Vector3, u: Instance)
    return x, fn, v, u
end
return formal, bare
