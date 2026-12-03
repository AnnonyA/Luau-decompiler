local function build(scope, other)
    local state = { scope = scope }
    local destroy = function()
        other.scope = nil
    end
    state.oldestTask = destroy
    table.insert(scope, destroy)
    return state
end
return build
