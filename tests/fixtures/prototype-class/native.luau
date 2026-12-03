local layout = { offset = 2 }
local meta = { __index = layout }
function layout:read()
    return layout.offset + self.value
end
local function build(value)
    return setmetatable({ value = value }, meta)
end
return build
