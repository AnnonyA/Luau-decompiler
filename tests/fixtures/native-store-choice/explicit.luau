local function assign(parent, name)
    local obj
    if SERVER then
        obj = make()
        obj.Name = name
        obj.Parent = if parent then parent else fallback
    else
        obj = client()
    end
    return obj
end
return assign
