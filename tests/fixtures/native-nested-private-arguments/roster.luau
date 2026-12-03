local consume = require(script.Parent.Consume)
local function arrayInput()
    local payload = {{ "one", 17 }, { "two", 29 }}
    local result = consume(payload, "array")
    return result, result
end
local function recordInput()
    local payload = {header = {tag = "ok"}, value = 13}
    local result = consume(payload, "record")
    return result, result
end
local function liveAlias()
    local child = { "shared" }
    local payload = {child, child}
    local result = consume(payload, "alias")
    return result, child
end
local function inline(callback)
    local result = consume({{callback(), 2}}, "effect")
    return result, result
end
return arrayInput, recordInput, liveAlias, inline
