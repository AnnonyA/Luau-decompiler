return function(make, measure)
    local Inventory = {
        item = make("part"),
        amount = measure(3),
    }
    return Inventory
end
