local count = 1
local function inc()
    count += 4
    return count
end
local function see()
    return count
end

print(see() - inc(), count)
count = 1
print(inc() - see(), count)
count += 4
print(count + count, count)
