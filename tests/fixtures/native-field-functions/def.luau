local target={}
observe(target)
local count=0
function target.warn(value)
    count+=1
    warn(value)
    return count,nil
end
return target
