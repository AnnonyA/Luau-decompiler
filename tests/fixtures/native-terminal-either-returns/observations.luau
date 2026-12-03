local function shared(values, amount, fallback, process)
    if #values == 0 or amount == 0 then
        return fallback({})
    end
    return process(values, amount)
end

local function separate(values, amount, fallback, process)
    if #values == 0 then
        return fallback({})
    end
    if amount == 0 then
        return fallback({})
    end
    return process(values, amount)
end
return shared, separate
