local function create(seed)
    local Handlers = {
        produce = function(value) return value + seed end,
        report = function(value) return value, nil, seed end,
    }
    local Values = { seed, seed + 2 }
    return Handlers, Values
end
return create
