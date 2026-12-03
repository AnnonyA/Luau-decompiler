return function(value, meta)
    local record = setmetatable({
        ClassName = "Example",
        payload = value,
        alive = value ~= nil,
    }, meta)
    return record, nil, rawget(record, "payload"), nil
end
