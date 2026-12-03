local function assign(parent, name)
    local obj
    if SERVER then
        obj = make()
        obj.Name = name
        obj.Parent = parent or fallback
    else
        obj = client()
    end
    return obj
end
return assign
