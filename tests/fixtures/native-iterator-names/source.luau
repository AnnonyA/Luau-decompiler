local rows = ...
local total = 0
local held = {}
for sourceIndex, originalValue in rows do
    total += originalValue
    do
        local originalValue = total * 2
        held[#held + 1] = function()
            return originalValue
        end
    end
end
return total, nil, held, nil
