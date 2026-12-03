local function positive(repeatCount, callback, ...)
    assert(type(repeatCount) == "number", "Parameter #1 (repeatCount) to Run.invoke must be a number")
    local record = { ... }
    return function()
        return callback(repeatCount, record[1], record[2], nil)
    end
end
local function negative(witness, callback)
    assert(type(witness) == "number", "Parameter #2 (wrongSlot) to Run.invoke must be a number")
    return callback(witness, nil)
end
return positive, negative
