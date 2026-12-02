return function(first, second, produce)
    local result = true
    if first() == 1 then
        result = false
        if second() == 1 then
            result = produce()
        end
    end
    consume(result)
end
