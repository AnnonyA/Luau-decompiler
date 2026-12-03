local function run(limit)
    local value = 100
    local i = 0
    local last = {}
    while i < limit do
        i += 1
        value = #string.format("%s|%g", "end" .. tostring(i), 0/0)
        local callbacks = {}
        for k = 1, 2 do
            local delta = -k * 0.5
            callbacks[k] = function()
                value += delta
                delta += 1
                return value + delta
            end
            value -= 1
        end
        print(callbacks[1](), callbacks[2](), callbacks[1](), value)
        last = callbacks
        if i <= 2 then continue end
        value = 0
    end
    return value, last
end
local zero = run(0)
local value, last = run(2)
print(zero, value, last[2]())
