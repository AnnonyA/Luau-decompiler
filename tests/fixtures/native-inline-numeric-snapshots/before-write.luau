local tally = 0
local function grow(n)
    tally += n
end
local function bound(x, lo, hi)
    if x < lo then return lo end
    if hi < x then return hi end
    return x
end
for i = -2, 12, 5 do
    print(i, bound(i, 0, 10))
    grow(i)
end
while tally > 0 do
    local prior = tally
    tally += 1
    tally -= bound(prior, 2, 7)
    print(prior, tally)
    if tally % 3 == 0 then break end
end
print(tally)
