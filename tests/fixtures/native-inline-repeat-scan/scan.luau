local function scan(input)
    local n=0
    repeat
        n+=1
        local value=input[n]
    until value == nil or value < 0
    return n
end
local a=scan({1, 2, -1, 5})
local b=scan({})
return a, b, scan, nil
