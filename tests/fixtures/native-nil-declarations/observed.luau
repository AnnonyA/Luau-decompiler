local disabledProvider = nil
local function passthrough(...)
    return disabledProvider, ...
end
return passthrough
