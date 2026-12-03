local function create(renderer)
    local function dispatch(supply)
        return (renderer.draw)(supply())
    end
    return dispatch
end
return create
