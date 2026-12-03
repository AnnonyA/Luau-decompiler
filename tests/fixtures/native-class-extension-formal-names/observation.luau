local function include(receiver, mixin)
    assert(type(mixin) == "table", "mixin must be a table")
    for key, value in pairs(mixin) do
        if key ~= "included" and key ~= "static" then
            receiver[key] = value
        end
    end
    for key, value in pairs(mixin.static or {}) do
        receiver.static[key] = value
    end
    if type(mixin.included) == "function" then
        mixin:included(receiver)
    end
    return receiver
end
local function reversed(receiver, payload)
    assert(type(payload) == "table", "mixin must be a table")
    for key, value in pairs(receiver) do
        if key ~= "included" and key ~= "static" then
            payload[key] = value
        end
    end
    for key, value in pairs(payload.static or {}) do
        receiver.static[key] = value
    end
    if type(payload.included) == "function" then
        payload:included(receiver)
    end
    return receiver
end
return include, reversed
