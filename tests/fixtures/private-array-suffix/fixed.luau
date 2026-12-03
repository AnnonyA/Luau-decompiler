return function(codec, value, produce)
    return codec.finish({
        value.trace or value.error,
        (produce(value.context)),
    })
end
