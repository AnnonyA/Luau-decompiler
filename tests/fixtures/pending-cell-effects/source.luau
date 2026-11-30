local count = 0
local function bump()
    count += 1
    return count
end
local box = { name = bump() }
count = 7
print(box.name, count)
