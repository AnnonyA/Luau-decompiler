local function use(parent, name)
    return (if parent then parent else fallback):Lookup(name)
end
return use
