local function dispatch(source, limit)
    local n: number? = tonumber(source)
    if n then
        for ignored = 1, limit do
            return "number " .. n * 2, nil, n
        end
        return
    end
    local first = string.match(source, "^%a+")
    if first then
        return "word " .. first, nil, 3
    else
        return "other", nil, 2
    end
end
return dispatch
