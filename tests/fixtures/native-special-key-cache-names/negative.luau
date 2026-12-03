local registry = {}
local function make(which, alternate)
    local stored = registry[which]
    if stored == nil then
        local entry = {type = "SpecialKey", kind = "Example", stage = "observer"}
        function entry.apply(callback, ...)
            return callback(which, alternate, ...)
        end
        stored = entry
        registry[alternate] = stored
    end
    return stored
end
return make
