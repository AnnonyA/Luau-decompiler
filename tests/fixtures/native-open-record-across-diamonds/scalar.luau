local function build(condition, first, tail)
    return {
        a = nil or false,
        b = false or nil,
        [condition and "left" or "right"] = 0 and "chosen",
        first() or "fallback",
        (tail()),
    }
end
return build
