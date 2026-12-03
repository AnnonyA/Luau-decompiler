local function one(a,b,group)
    local useOther = group.other()
    return if group.skip() then a == b or a ~= a and b ~= b
        elseif group.sameType(a,b) and (useOther or group.frozen(a) or group.meta(a) ~= nil) then a == b
        else false
end

local function independent(a,b,group)
    if group.other() then
        return a == b
    elseif group.frozen(a) then
        return a == b
    elseif group.meta(a) ~= nil then
        return a == b
    else
        return false
    end
end
return one,independent
