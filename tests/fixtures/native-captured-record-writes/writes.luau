local state = { first = true }
local record = {}
record.left = "alpha"
record["right-value"] = "beta"

local function selectValue()
    if state.first then return record.left, nil end
    return record["right-value"], nil
end

print(selectValue())
state.first = false
print(selectValue())
