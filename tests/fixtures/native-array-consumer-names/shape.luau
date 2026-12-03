local at = require(script.Parent.at)
local unspecific = require(script.Parent.reader)
local function dense()
    local array = { 2, 4, 8 }
    return at(array, 2), nil, at(array, -1), nil
end
local function dictionary()
    local record = { a = 8, b = 16 }
    return at(record, 2), nil, at(record, -1), nil
end
local function unknown()
    local list = { 7, 8, 12 }
    return unspecific(list, 2), nil, at(list, -1), nil
end
local function named()
    local deliberate = { 8, 11, 12 }
    return at(deliberate, 2), nil, at(deliberate, -1), nil
end
return dense, dictionary, unknown, named
