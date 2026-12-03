local Players = game:GetService("Players")
local function outer()
    return Players.Name
end
local function nested()
    local Players: userdata = game:GetService("Players")
    return function()
        return Players.Name
    end
end
return outer, nested()
