local count, source = ...
local acc = math.abs(source)
print(acc)
local rolling = 0
for slot = 1, count do
    rolling += slot * 2
end
print(rolling, acc)
