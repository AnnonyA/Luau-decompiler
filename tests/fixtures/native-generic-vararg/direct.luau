local function collect(...)
    local seen = {}
    local result = {}
    for index, value in ipairs({ ... }) do
        seen[index] = value
        result[index] = value * 2
    end
    return seen, nil, result
end
return collect
