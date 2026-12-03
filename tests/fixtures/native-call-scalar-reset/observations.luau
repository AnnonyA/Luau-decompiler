local function shared(left,right,observer)
    left = observer.measure(left)
    right = observer.measure(right)
    if left ~= left or right ~= right then
        observer.warn("shared")
        left,right=0,0
    end
    return left,right
end
local function separate(left,right,observer)
    if left ~= left then
        observer.warn("separate")
        left,right=0,0
    elseif right ~= right then
        observer.warn("separate")
        left,right=0,0
    end
    return left,right
end
return shared,separate
