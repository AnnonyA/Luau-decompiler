local function controls(first, step)
    local left, right = first, step
    return function()
        left += step
        return left
    end, function()
        right += first
        return right, nil
    end
end
local advance, nextValue = controls(2, 3)
print(advance(), nextValue(), advance(), nextValue())
