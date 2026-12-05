local entries = {}
local function push(label, callback)
    entries[#entries + 1] = { label, callback }
end
local tick = 0
repeat
    local slot = tick * 2
    push(`tick:{tick}`, function(delta)
        slot += delta or 1
        return slot
    end)
    tick += 1
until slot >= 4 and (function()
    slot += 100
    return true
end)()
for _, entry in entries do
    print(entry[1], entry[2](2))
end
