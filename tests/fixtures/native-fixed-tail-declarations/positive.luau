local event = ""
local function first()
    event ..= "A"
    return 4, 999
end
local function many()
    event ..= "B"
    return nil, 7, nil, 900
end
local a, b, c, d = first(), many()
print(a, b, c, d, event, select("#", a, b, c, d))
