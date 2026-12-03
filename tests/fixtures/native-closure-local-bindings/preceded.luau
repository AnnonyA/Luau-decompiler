local function create()
    local ready = {}
    local queued = {}
    local depth = 0
    local advance
    observe(function() return advance end)
    function advance(amount)
        if depth > 0 and ready[amount] == nil then
            queued[amount] = true
        else
            ready[amount] = true
        end
        local function remove()
            ready[amount] = nil
            queued[amount] = nil
        end
        return remove, nil, amount, nil
    end
    local function latest(callback)
        depth += 1
        callback(ready)
        depth -= 1
        for k, v in pairs(queued) do ready[k] = v end
        table.clear(queued)
        return depth
    end
    return advance, latest
end
return create
