local api = {}
function api.launch(value)
    local out = {}
    for i = 1, 2 do
        out[i] = value + math.abs(i)
    end
    return nil, out, value
end
local hole, out, original = api.launch(8)
print(hole == nil, out[1], out[2], original)
return api
