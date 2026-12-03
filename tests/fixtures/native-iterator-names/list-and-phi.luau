local incoming = ...
local packet = { incoming, 4, 8 }
local numbers, chars = 0, 0
for sourceIndex, entryValue in packet do
    if type(entryValue) == "number" then
        numbers += entryValue
    else
        chars += #entryValue
    end
end
local witness
do
    local packet = { numbers, chars }
    witness = function()
        return packet
    end
end
return packet, nil, witness, nil
