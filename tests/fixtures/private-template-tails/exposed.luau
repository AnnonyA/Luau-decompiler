return function(value, meta, observe)
    local record = { ClassName = "Example", payload = value, alive = nil }
    observe(record)
    record.alive = value ~= nil
    setmetatable(record, meta)
    return record, nil, rawget(record, "payload"), nil
end
