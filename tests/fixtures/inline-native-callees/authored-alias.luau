return function(input)
    local saved = assert
    observe("before")
    saved(type(input) == "table", "condition")
    return input, nil, 7, nil
end
