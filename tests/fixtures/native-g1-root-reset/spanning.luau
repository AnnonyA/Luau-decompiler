local pinned = make(91)
do
    local function read(fn, delta)
        return fn(delta), nil, delta
    end
    local v1 = make(101)
    local v2 = make(102)
    local v3 = make(103)
    local v4 = make(104)
    local v5 = make(105)
    local v6 = make(106)
    local v7 = make(107)
    local v8 = make(108)
    local v9 = make(109)
    local v10 = make(110)
    local v11 = make(111)
    emit(1, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, read)
end
do
    local function read(fn, delta)
        return fn(delta), nil, delta
    end
    local v1 = make(201)
    local v2 = make(202)
    local v3 = make(203)
    local v4 = make(204)
    local v5 = make(205)
    local v6 = make(206)
    local v7 = make(207)
    local v8 = make(208)
    local v9 = make(209)
    local v10 = make(210)
    local v11 = make(211)
    emit(2, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, read)
end
do
    local function read(fn, delta)
        return fn(delta), nil, delta
    end
    local v1 = make(301)
    local v2 = make(302)
    local v3 = make(303)
    local v4 = make(304)
    local v5 = make(305)
    local v6 = make(306)
    local v7 = make(307)
    local v8 = make(308)
    local v9 = make(309)
    local v10 = make(310)
    local v11 = make(311)
    emit(3, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, read)
end
do
    local function read(fn, delta)
        return fn(delta), nil, delta
    end
    local v1 = make(401)
    local v2 = make(402)
    local v3 = make(403)
    local v4 = make(404)
    local v5 = make(405)
    local v6 = make(406)
    local v7 = make(407)
    local v8 = make(408)
    local v9 = make(409)
    local v10 = make(410)
    local v11 = make(411)
    emit(4, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, read)
end
emit(5, pinned)
