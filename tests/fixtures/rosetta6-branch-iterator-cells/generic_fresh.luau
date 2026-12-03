local listeners = {}
local state = "outside"
for _, start in {1,2,3} do
    local state = start
    local count = 0
    repeat
        count += 1
        state += count
    until count >= 2
    listeners[#listeners+1] = function()
        state += 10
        return state, count
    end
    if start == 2 then break end
    state += 100
end
print(state, listeners[1](), listeners[2](), listeners[1]())
