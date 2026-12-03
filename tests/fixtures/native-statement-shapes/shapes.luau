local separate = {}
separate.mode = "split"
separate.debug = false
local reserved = { mode = "literal", debug = false }
local function explicit(value, left, right)
    if typeof(value) ~= "table" then
        return left.item
    else
        return right.item
    end
end
local function expression(value, left, right)
    return if typeof(value) ~= "table" then
        left.item
    else
        right.item
end
local function readRecords()
    return separate, reserved
end
return separate, reserved, explicit, expression, readRecords
