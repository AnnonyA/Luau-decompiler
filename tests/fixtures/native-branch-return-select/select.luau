local function similarity(a,b,flag,hard)
    return if not (flag or hard) then a == b or a ~= a and b ~= b
        elseif flag == 1 and (hard or frozen(a) or meta(a) ~= nil) then a == b
        else false
end
return similarity
