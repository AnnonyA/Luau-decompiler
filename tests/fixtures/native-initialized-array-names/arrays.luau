local DEFAULT_ANCESTORS = {workspace, game:GetService("Players")}
local function choose(config)
    return config.Ancestors or DEFAULT_ANCESTORS
end
local function live(other)
    local record = {}
    observe(record)
    record[1] = other
    return record
end
local function shadow(config)
    local DEFAULT_ANCESTORS = config.Spare
    if DEFAULT_ANCESTORS then
        return DEFAULT_ANCESTORS
    end
    return choose(config)
end
return choose, live, shadow
