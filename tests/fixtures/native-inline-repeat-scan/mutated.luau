local function scan(input)
    local n=0
    repeat
        n+=1
        local value=input[n]
    until value == nil or value < 0
    return n
end
local array={1,2,3}
array[2]=-1
local a=scan(array)
return a, nil, scan, nil
