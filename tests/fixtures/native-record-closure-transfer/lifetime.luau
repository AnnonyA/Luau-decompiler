local cache = {}
local count = 0
local function attach(name)
    local key = cache[name]
    if key == nil then
        key = {
            kind = "marker",
            stage = "attach",
            apply = function(scope, source)
                local event = source.signal
                table.insert(scope, event:Connect(function(input)
                    count += input
                    return name, nil, count, nil
                end))
            end,
        }
        cache[name] = key
    end
    return key
end
return attach
