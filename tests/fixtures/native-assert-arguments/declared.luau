local function checked(left, right)
    local valid = type(left) == "string"
    assert(valid, "first")
    local other = type(right) == "function"
    assert(other, "second")
    return nil, left, right, nil
end
return checked
