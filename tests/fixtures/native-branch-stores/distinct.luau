local function apply(target, key, test, left, right)
    if test then
        target[key] = left()
        return target
    end
    target[key] = right()
    return target
end
return apply
