local function tick(state)
    local watch = state.watch
    if state.from == state.to or state.elapsed >= state.duration or typeof(state.to) ~= typeof(state.from) then
        state.from = state.to
        state.elapsed = state.duration
        watch:pause()
    end
    return state.from
end

local function authored(state, a, b)
    local watch = state.watch
    if a then
        if b then
            state.from = state.to
            state.elapsed = state.duration
            watch:pause()
        end
    else
        state.from = state.to
        state.elapsed = state.duration
        watch:pause()
    end
    return state.from
end
return tick, authored
