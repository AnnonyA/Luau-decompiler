local config = {enabled = false, other = true}
local useConfig = false
local function supported()
    if useConfig then
        return config.enabled
    end
    return true
end
local first = supported()
useConfig = true
local second = supported()
config.enabled = true
local third = supported()
print(first, second, third)
