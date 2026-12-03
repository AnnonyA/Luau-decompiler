local function apply(target, key, test, left, right)
    if test then
        target[key] = left()
    else
        target[key] = right()
    end
    return target
end
return apply
