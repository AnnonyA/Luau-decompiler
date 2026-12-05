local count = 0
local log = {}
local function scan(list, key)
    if not (#list > 0) then
        if key then count += 1 end
        return
    end
    local index = 0
    repeat
        index += 1
        if list[index] == key then
            count += 100
            return
        end
    until #list <= index
end
local proxy = { 1, 2, 3 }
setmetatable(proxy, { __len = function()
    log[#log+1] = tostring(debug.info(2, "n"))
    return 3
end })
scan(proxy, 2)
print(count, table.concat(log, ";"))
