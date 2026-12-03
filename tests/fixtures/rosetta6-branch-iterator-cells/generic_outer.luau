local observers = {}
local text = "initial"
for key in {"a","b","c"} do
    local r = 0
    repeat
        r += 1
        text = tostring(key)..":"..r
    until r >= 2
    observers[key] = function()
        return text, r
    end
    text = "finish:"..key
end
print(text)
for _, observe in observers do print(observe()) end
