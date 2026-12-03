local function shared(input, state, initial, report, done)
    local chosen
    if typeof(input) == "function" then
        chosen = input(state)
        if chosen == nil then return nil, "abort", nil end
    elseif typeof(input) == "table" then
        chosen = input
    else
        report("invalid")
    end
    return done(chosen, state), nil
end
local function guarded(input, state, initial, report, done)
    local chosen = initial
    if typeof(input) == "function" then
        chosen = input(state)
        if chosen == nil then return nil, "abort", nil end
    elseif typeof(input) == "table" then
        chosen = input
    else
        report("invalid")
    end
    return done(chosen, state), nil
end
return shared,guarded
