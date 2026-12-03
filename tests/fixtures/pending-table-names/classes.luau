local Class = {}
Class.__index = Class

function Class.new(value)
    return setmetatable({value = value}, Class)
end

do
    local Scratch = {value = "temporary"}
    print(Scratch.value)
end

local Subclass = {}
Subclass.__index = Subclass
function Subclass.new(value)
    return setmetatable({value = value}, Subclass)
end

return Class, Subclass
