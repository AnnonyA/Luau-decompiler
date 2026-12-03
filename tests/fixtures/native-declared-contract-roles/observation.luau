local function assemble(check, children)
    if check then
        assert(typeof(children) == "table" or children == nil, "`children` must be a table or nil")
    end
    return children
end
local function widget(name)
    assert(type(name) == "string", "Widget must be created using a string name!")
    return name
end
local function independent(first, second)
    assert(typeof(first) == "table" or second == nil, "`both` must be a table or nil")
    return first, second
end
local function canonical(realInput)
    assert(typeof(realInput) == "table", "`options` must be a table")
    return realInput
end
return assemble, widget, independent, canonical
