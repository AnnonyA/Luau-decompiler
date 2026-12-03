local function pick(values, spot)
    local size = #values
    if spot < 1 then
        spot += size
    end
    return values[spot]
end
return pick
