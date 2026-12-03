local hub = Services.Bridge
Pulse("two")
local _Opaque = Pulse("one")
local function nextValue()
    return Pulse("three")
end
return nextValue
