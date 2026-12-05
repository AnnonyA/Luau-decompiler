local function nextShown(rows, from)
    local chosen = nil
    for i = from + 1, #rows do
        if rows[i].show then
            chosen = i
            break
        end
    end
    if chosen ~= nil then
        return "show " .. chosen .. " " .. rows[chosen].label
    end
    return "none"
end
local function pass(expose)
    local rows = {{ show = true, label = "a" }, { show = false, label = "b" }, { show = true, label = "c" }}
    expose(rows)
    local first = nextShown(rows, 0)
    local second = nextShown(rows, 1)
    return first, second, nextShown(rows, 3), nil
end
return pass
