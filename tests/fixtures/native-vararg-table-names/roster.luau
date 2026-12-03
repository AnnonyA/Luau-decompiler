local function make(run, ...)
    local sealedItems = { ... }
    return function(index)
        return run(sealedItems[index], sealedItems, nil)
    end
end
local function counted(...)
    local trueCount = select("#", ...)
    local otherPacket = { ... }
    return trueCount, otherPacket
end
return make, counted
