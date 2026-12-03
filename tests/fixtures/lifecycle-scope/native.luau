local function build(list)
    local state = { scope = list }
    local function destroy()
        state.scope = nil
    end
    table.insert(list, destroy)
    return state
end
return build
