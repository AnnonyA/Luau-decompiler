local function collect(...)
    local seen = {}
    local result = {}
    local iterate = ipairs
    local arguments = { ... }
    for index, value in iterate(arguments) do
        seen[index] = value
        result[index] = value * 2
    end
    return seen, nil, result
end
return collect
