return function(flag, host)
    local duration = host.seed
    if flag then
        duration = host.alt
    end
    return duration * host.factor
end
