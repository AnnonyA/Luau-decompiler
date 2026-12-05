local events = {}
local function choose()
    events[#events + 1] = "condition"
    return table.concat(events) == "condition"
end
local state = 1
local function step(delta)
    state += delta
    return state
end
state = if choose() then state + 4 else state - 4
step(2)
print(state, table.concat(events, ";"))
