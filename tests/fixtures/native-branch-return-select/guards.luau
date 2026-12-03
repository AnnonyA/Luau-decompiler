local function similarity(a,b,flag,hard)
    if not flag and not hard then
        return a == b or a ~= a and b ~= b
    end
    if flag == 1 and (hard or frozen(a) or meta(a) ~= nil) then
        return a == b
    end
    return false
end
return similarity
