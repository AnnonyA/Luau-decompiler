local limit = ...
local total = 0
for scaleFactor = 1, limit do
    total += scaleFactor * 3
end
print(total)
return total
