local count = 0
local function attach(name)
    local key = {kind="marker",stage="attach"}
    observe(key, key.apply)
    function key.apply(scope, source)
        local event = source.signal
        local callback = function(input)
            count += input
            return name, nil, count, nil
        end
        observe(callback, key)
        table.insert(scope, event:Connect(callback))
    end
    return key
end
return attach
