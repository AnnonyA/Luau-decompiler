local value = 10
do
    emit(function(delta)
        value += delta
        return value, nil, "first"
    end)
end
value = 20
do
    emit(function(delta)
        value += delta
        return value, nil, "second"
    end)
end
mark("done")
