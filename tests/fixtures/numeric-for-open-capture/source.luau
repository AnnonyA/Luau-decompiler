local text = "before"
local flag = true
local count = 0
repeat
    count += 1
    for i = 3, 4 do
        text = ("AA"):lower()
        local function remember(...)
            return i, text, ...
        end
        text ..= tostring(#text)
    end
    flag = text >= string.format("%s|%g", text, -2.5)
until count >= 4
print(text, flag)
