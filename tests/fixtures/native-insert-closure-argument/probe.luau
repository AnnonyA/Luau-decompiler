local function fresh(label)
    local out = {}
    table.insert(
        out,
        function(value)
            return label, nil, value, #out
        end
    )
    return out[1], out[1]
end
local function shared(label)
    local state = label
    local out = {}
    table.insert(out, function(value)
        return state, nil, value, #out
    end)
    state = "changed"
    return out[1]
end
local function named(label)
    local out = {}
    local function installed(value)
        return label, nil, value, #out
    end
    table.insert(out, installed)
    return out[1]
end
return fresh, shared, named
