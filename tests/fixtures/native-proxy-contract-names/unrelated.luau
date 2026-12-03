local strict = require(script.Parent.strict)
local proxy = newproxy(true)
local private = {answer=17}
local unrelated = {answer=29}
getmetatable(proxy).__index = private
getmetatable(proxy).__tostring = function() return "DemoWidget" end
strict(unrelated, "Widget")
return proxy
