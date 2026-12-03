local function checked(left, right)
    assert(type(left) == "string", "first")
    assert(type(right) == "function", "second")
    return nil, left, right, nil
end
return checked
