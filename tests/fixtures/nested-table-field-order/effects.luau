local trace = ""
local function value(label, ...)
    trace ..= label
    return ...
end
local t = {
    hidden = value("a", true),
    items = {value("b", "x", nil, "y", nil)},
    tail = value("c", false),
}
local function observe()
    return t.items, t.items[1], t.items[2], t.items[3], t.items[4], t.hidden, t.tail
end
local same, a, b, c, d, e, f = observe()
print(trace, same == t.items, a, b, c, d, e, f, select("#", observe()))
