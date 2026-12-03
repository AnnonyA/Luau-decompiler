local function produce(flag)
    local name = debug.info(1, "n")
    if flag then
        return name, nil, 9
    end
    return nil, name
end
local function scalar()
    return (debug.info(1, "n"))
end
local function report(...)
    print(select("#", ...), ...)
end
local function packet(flag)
    return (true and produce)(flag)
end
local function single()
    return (true and scalar)()
end
report(packet(true))
report(packet(false))
report(single())
