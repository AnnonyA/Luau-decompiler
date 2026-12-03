local current = 4
local stable = false
return function(replace, value)
    if replace then
        current = value
        stable = true
    end
    return current, nil, stable, nil
end
