local target={}
observe(target)
local count=0
local function warn2(value)
    count+=1
    warn(value)
    return count,nil
end
target.warn=warn2
return target
