local function shared(read, inspect, callback, notify, done)
    local ok, event = pcall(read)
    if not ok or typeof(event) ~= "table" then
        notify("lookup", nil, (inspect()))
    elseif typeof(callback) ~= "function" then
        notify("handler", nil, 5)
    else
        done(event,callback)
    end
end
local function independent(read, inspect, callback, notify, done)
    local ok, event = pcall(read)
    if not ok then
        notify("lookup", nil, (inspect()))
    elseif typeof(event) ~= "table" then
        notify("lookup", nil, (inspect()))
    elseif typeof(callback) ~= "function" then
        notify("handler", nil, 5)
    else
        done(event,callback)
    end
end
return shared,independent
