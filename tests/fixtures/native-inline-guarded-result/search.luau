local function locate(entries, needle)
    local found = nil
    for i, value in entries do
        if value == needle then
            found = i
            break
        end
    end
    if found == nil then
        return "missing"
    end
    return found
end

local first = locate({9, 4, 9, 4}, 4)
local second = locate({1, 3}, 8)
local empty = locate({}, 5)

local function via(entries, needle)
    return locate(entries, needle)
end

return first, second, via, empty, nil
