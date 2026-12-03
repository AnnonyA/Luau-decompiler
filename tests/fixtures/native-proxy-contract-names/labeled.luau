local strict = require(script.Parent.strict)
local Widget = newproxy(true)
local private = {answer=17}
getmetatable(Widget).__index = private
getmetatable(Widget).__tostring = function() return "DemoWidget" end
strict(private, "Widget")
return Widget
