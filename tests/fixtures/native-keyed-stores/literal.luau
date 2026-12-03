local keys = require("phase-names")
local messages = {
    [keys.First] = "one",
    [keys.Second] = "two",
    [keys.Third] = "three",
    ["default"] = "fallback",
}
return messages
