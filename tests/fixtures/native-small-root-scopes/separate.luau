do
    local value = 10
    emit(function(delta)
        value += delta
        return value, nil, "first"
    end)
end
do
    local value = 20
    emit(function(delta)
        value += delta
        return value, nil, "second"
    end)
end
mark("done")
