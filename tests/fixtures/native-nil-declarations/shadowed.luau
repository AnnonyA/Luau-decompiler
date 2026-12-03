local provider = nil
return function(provider, ...)
    local function read()
        return provider
    end
    do
        local provider = "inner"
        return read(), provider, ...
    end
end
