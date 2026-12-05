local count = 1
local function inc()
    count += 4
    return count
end
print(count, inc(), count)
print(math.max(count, inc()), count)
print(select(2, count, inc(), count))
local list = { count, inc(), count }
print(list[1], list[2], list[3])
