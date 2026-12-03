return function(provider, payload)
    return payload.Value == nil and provider.None or provider.Some(payload.Value)
end
