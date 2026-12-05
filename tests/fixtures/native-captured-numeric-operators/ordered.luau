local count = 1
local function inc()
    count += 4
    return count
end

print(count - inc(), count)
count = 1
print(inc() - count, count)
count = 1
print(count + inc(), count)
count = 1
print(inc() * count, count)
count = 1
print(count / inc(), count)
count = 1
print(inc() // count, count)
count = 1
print(count % inc(), count)
count = 1
print(inc() ^ count, count)
