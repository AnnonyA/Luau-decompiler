local count = 0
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
local hit = { 1, 2, 3 }
local missed = { 6, 7, 8 }
scan(hit, 2)
scan(missed, 2)
print(count)
