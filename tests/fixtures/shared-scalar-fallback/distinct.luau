return function(provider, payload)
    return if payload.Value == nil then provider.None or provider.Missing(payload.Value) else provider.Some(payload.Value)
end
