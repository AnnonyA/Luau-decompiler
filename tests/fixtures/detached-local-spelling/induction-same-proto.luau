local source, stop = ...
local i = math.abs(source)
print(i)
local total = 0
for step = 1, stop do
    total += step * 3
end
print(total, i)
