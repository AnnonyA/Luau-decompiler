local Methods = {}
function Methods.Wrap(handle: userdata)
    assert(typeof(handle) == "userdata", "expected userdata, got " .. typeof(handle))
    return handle:Ping()
end
function Methods:Keep(value: number)
    return self:Ping(), value
end
return Methods
