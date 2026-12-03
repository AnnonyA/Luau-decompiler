local observe = require(script.Parent.Observe)
local function positive()
    local earlierOne = { "first", "before" }
    local earlierTwo = { "second" }
    local result = observe(earlierOne, nil, earlierTwo)
    return result, result
end
local function keyed()
    local boxed = { key = "box", number = 8 }
    local result = observe(boxed, false)
    return result, result
end
local function inline()
    local result = observe({ "inline" }, nil, { "always" })
    return result, result
end
local function effectful(first)
    local result = observe({ first() }, false)
    return result, result
end
return positive, keyed, inline, effectful
