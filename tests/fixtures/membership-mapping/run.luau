local mapMembers = require("./subject")
local marker = {}
local source = {[marker] = "payload", skip = 99, one = false, two = 1}
local seen = {}
local output = mapMembers(source, function(key, owner)
    assert(owner == source and not seen[key])
    seen[key] = true
    if key == marker then return marker, nil, "ignored" end
    if key == "skip" then return nil, "ignored" end
    return false, true
end)
print(output[marker] == true, output[false] == true, output.skip == nil, seen.one, seen.two, seen.skip, seen[marker])
