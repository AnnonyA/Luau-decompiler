local function build(scope)
    local state = { scope = scope }
    local function destroy()
        state.scope = nil
    end
    table.insert(scope, destroy)
    return state
end
return build
