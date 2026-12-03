local function makeSetter(api, create, sentinelA, sentinelB)
    local function set(node, key, nextValue, oldValue)
        if nextValue == oldValue then return end
        if key == sentinelA or key == sentinelB then return end
        local kind = api.of(key)
        if kind == api.Event or kind == api.Change then
            if node.manager == nil then
                node.manager = create(node.target)
            end
            local label = key.name
            if kind == api.Change then
                node.manager:change(label, nextValue)
            else
                node.manager:event(label, nextValue)
            end
            return
        end
        local nextIsBound = api.of(nextValue) == api.Binding
        local oldIsBound = api.of(oldValue) == api.Binding
        if oldIsBound then
            local disconnect = node.disconnects[key]
            disconnect()
            node.disconnects[key] = nil
        end
        if nextIsBound then
            api.bind(node, key, nextValue)
        else
            node.target[key] = nextValue
        end
    end
    return set
end

local function makeDistinctSetter(api, create)
    local function set(node, key, nextValue)
        local kind = api.of(key)
        if kind == api.Event then
            if node.manager == nil then
                node.manager = create(node.target)
            end
            local label = key.name
            node.manager:event(label, nextValue)
            return
        elseif kind == api.Change then
            if node.manager == nil then
                node.manager = create(node.target)
            end
            local label = key.name
            node.manager:change(label, nextValue)
            return
        end
        node.target[key] = nextValue
    end
    return set
end
return makeSetter, makeDistinctSetter
