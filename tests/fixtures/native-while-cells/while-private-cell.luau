local callbacks = {}
local outer = 17
local i = 0
while i < 3 do
    i += 1
    local own = i * 100
    callbacks[i] = function()
        own += 1
        return own, outer
    end
    outer -= i
    if i < 3 then continue end
    own += 10
end
print(callbacks[1](), callbacks[2](), callbacks[3](), outer)
