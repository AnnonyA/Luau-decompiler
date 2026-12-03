local inspect = type
local fail = error
local exports = {}
observe(exports)
local function worker(self, value)
    if inspect(value) ~= "string" then
        local detail = inspect(value)
        local template = "Usage: Example:Apply(entry): 'entry' - string expected got '%s'."
        fail((template.format)(template, detail), 2)
    end
    return value, nil, #value, nil
end
exports.Apply = worker
local function other(self, payload)
    if inspect(payload) ~= "string" then
        local detail = inspect(payload)
        local template = "Usage: Example:Unlisted(stale): 'stale' - string expected got '%s'."
        fail((template.format)(template, detail), 2)
    end
    return payload, nil, #payload, nil
end
exports.Other = other
return exports
