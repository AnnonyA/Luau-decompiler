local consume = selectConsumer()
return function(seed)
    local value, calls = seed, 0
    local record = {
        bump = function(amount)
            value += amount
            return value
        end,
    }
    observePartial(record)
    function record.read()
        calls += 1
        return value, calls
    end
    local reducer = consume(record)
    return reducer(nil)
end
