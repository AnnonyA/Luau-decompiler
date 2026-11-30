local count = 0
local function bump()
    count += 1
    return count
end
count = 7
local box = { name = bump() }
print(box.name, count)
