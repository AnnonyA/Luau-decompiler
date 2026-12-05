local event = ""
local function first()
    event ..= "A"
    return 4, 999
end
local function many(x)
    event ..= "B"
    return nil, x, nil, 900
end
local a = first()
local b, c, d = many(a)
print(a, b, c, d, event, select("#", a, b, c, d))
