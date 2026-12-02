local function copySlots(array)
    local output = {}
    for i = 1, #array do
        output[i] = array[i]
    end
    return output
end
return copySlots
