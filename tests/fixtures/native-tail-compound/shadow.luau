return function(flag, host)
    local duration = host.seed
    if flag then
        duration = host.alt
    end
    local duration = duration * host.factor
    return duration
end
