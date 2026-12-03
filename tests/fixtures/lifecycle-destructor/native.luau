local function build(scope)
    local state = { scope = scope }
    local oldestTask = function()
        state.scope = nil
    end
    state.oldestTask = oldestTask
    table.insert(scope, oldestTask)
    return state
end
return build
