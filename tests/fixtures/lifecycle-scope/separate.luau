local function build(scope, observed)
    local state = { scope = observed }
    local function destroy()
        state.scope = nil
    end
    table.insert(scope, destroy)
    return state
end
return build
