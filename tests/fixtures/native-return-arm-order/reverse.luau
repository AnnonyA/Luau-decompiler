local function choose(state, hook)
    state.checked = false
    if state.kind ~= "stop" then
        return hook(function(value)
            return state.name, nil, value
        end)
    end
    local selected = hook(function() return "early", nil, "sentinel" end)
    selected:stop()
    return selected
end

local function hook(run)
    return {run = run, stop = function() print("stopped") end}
end

local state = {kind = "stop", name = "initial"}
local stopped = choose(state, hook)
state.kind = "run"
local running = choose(state, hook)
state.name = "changed"
print(stopped.run(7))
print(running.run(7))
print(state.checked)
