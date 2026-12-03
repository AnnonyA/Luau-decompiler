local layout = { offset = 2 }
local other = { offset = 99 }
local meta = { __index = other }
function layout:read()
    return layout.offset + self.value
end
local function build(value)
    return setmetatable({ value = value }, meta)
end
return build
