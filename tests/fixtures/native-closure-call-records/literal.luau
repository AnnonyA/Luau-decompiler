local consume = selectConsumer()
return function(seed)
    local value, calls = seed, 0
    local reducer = consume({
        bump = function(amount)
            value += amount
            return value
        end,
        read = function()
            calls += 1
            return value, calls
        end,
    })
    return reducer(nil)
end
