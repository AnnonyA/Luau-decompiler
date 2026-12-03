local function use(parent, name)
    return (parent or fallback):Lookup(name)
end
return use
