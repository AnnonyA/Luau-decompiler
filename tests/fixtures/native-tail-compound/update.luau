return function(flag, host)
    local duration = host.seed
    if flag then
        duration = host.alt
    end
    duration *= host.factor
    return duration
end
