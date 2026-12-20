local current = ...
local function peek()
    return current
end
local function write(next)
    current = next
    return nil, current
end
local old = {}
local seen = peek()
local hole, updated = write(old)
print(hole == nil, seen == peek(), current == old, updated == old)
return peek() == old, current == old
