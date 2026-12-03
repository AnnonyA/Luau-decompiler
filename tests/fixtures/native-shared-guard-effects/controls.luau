local function update(state, goal, speed, damping, convert)
    local changedType = type(goal) ~= state.kind
    local stopwatch = state.watch
    local previous = state.goal
    if changedType or goal ~= state.goal or speed ~= state.speed or damping ~= state.damping then
        state.target = convert(goal)
        state.size = #state.target
        if changedType then
            state.position = table.clone(state.target)
            state.velocity = table.create(state.size, 0)
        else
            state.position = table.clone(state.position)
            state.velocity = table.clone(state.velocity)
        end
        state.kind = type(goal)
        state.goal = goal
        state.speed = speed
        state.damping = damping
        stopwatch:zero()
        stopwatch:start()
    end
    return previous ~= goal
end

local function authored(state, a, b)
    local stopwatch = state.watch
    if a then
        if b then
            state.position = table.clone(state.position)
            state.note = "position"
            stopwatch:zero()
            stopwatch:start()
        end
    else
        state.velocity = table.clone(state.velocity)
        state.note = "velocity"
        stopwatch:zero()
        stopwatch:start()
    end
    return state.note
end
return update, authored
