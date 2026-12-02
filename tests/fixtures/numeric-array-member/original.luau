local function decorate(input)
    function input.extra()
        return 9
    end
    local total = 0
    for index = 1, #input do
        total += input[index]
    end
    return total
end
return decorate
