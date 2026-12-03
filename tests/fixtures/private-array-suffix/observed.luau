return function(codec, value, produce)
    local list = {}
    codec.observe(list)
    list[1], list[2] = value.trace or value.error, (produce(value.context))
    return codec.finish(list)
end
