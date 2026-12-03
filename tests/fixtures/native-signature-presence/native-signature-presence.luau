local function plain(x)
    local held = x
    return function()
        return held + x + 1
    end
end
local function explicitlyTyped(x: number)
    local held: number = x
    return function()
        return held + x + 2
    end
end
print(plain(4)(), explicitlyTyped(4)())
