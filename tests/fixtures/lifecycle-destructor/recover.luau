local function build(scope)
    local state = { scope = scope }
    local destroy = function()
        state.scope = nil
    end
    state.oldestTask = destroy
    table.insert(scope, destroy)
    return state
end
return build
