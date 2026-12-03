return function(input)
    assert(type(input) == "table", "condition")
    assert(type(input) ~= "nil", "second")
    return input, nil, 7, nil
end
