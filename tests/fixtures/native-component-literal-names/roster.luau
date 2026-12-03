local Component = require(script.Parent.Component)
local Stranger = require(script.Parent.Stranger)
local function positive(marker)
    local witness = Component:extend("CounterDisplay")
    function witness:render(a,b,c)
        return self, marker, a, b, c
    end
    return witness, function() return witness end
end
local function negative(marker)
    local unrelated = Stranger:extend("ForeignWidget")
    function unrelated:render(a,b,c)
        return self, marker, a, b, c
    end
    return unrelated, function() return unrelated end
end
local function shadow(marker, TrackedWidget)
    local differentlyNamed = Component:extend("TrackedWidget")
    function differentlyNamed:render(a,b,c)
        return TrackedWidget, self, marker, a, b, c
    end
    return differentlyNamed, function() return differentlyNamed, TrackedWidget end
end
return positive, negative, shadow
