local function create(value, observe)
    local maxDepth = if type(value) == "number" then value else 1
    local chain = table.create(1)
    local function scan(depth)
        if depth < maxDepth then
            observe(depth)
            table.insert(chain, depth)
            return scan(depth + 1)
        end
        maxDepth += 2
        return depth, nil, maxDepth, nil
    end
    return scan, chain
end
return create
