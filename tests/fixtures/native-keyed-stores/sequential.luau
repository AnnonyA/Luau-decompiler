local keys = require("phase-names")
local messages = {}
messages[keys.First] = "one"
messages[keys.Second] = "two"
messages[keys.Third] = "three"
messages["default"] = "fallback"
return messages
