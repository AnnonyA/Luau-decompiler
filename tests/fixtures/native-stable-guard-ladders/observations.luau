local function attach(make, container, incoming, outgoing, dispatch)
    local host = make("Remote")
    host.slot = "active"
    local inbound = type(incoming) == "table" and #incoming > 0
    local outbound = type(outgoing) == "table" and #outgoing > 0
    if inbound and outbound then
        function host.Invoke(...)
            return outgoing[1](dispatch(incoming[1](...)))
        end
    elseif inbound then
        function host.Invoke(...)
            return dispatch(incoming[1](...))
        end
    elseif outbound then
        function host.Invoke(...)
            return outgoing[1](dispatch(...))
        end
    else
        host.Invoke = dispatch
    end
    host.Parent = container
    return host
end

local function mutable(readA, readB, change, dispatch)
    local host = {}
    local a, b = readA(), readB()
    if a then
        a = change(a)
        if b then
            function host.Invoke(...)
                return dispatch(a, ...)
            end
        elseif a then
            function host.Invoke(...)
                return dispatch("retained", ...)
            end
        elseif b then
            function host.Invoke(...)
                return dispatch("outbound", ...)
            end
        else
            host.Invoke = dispatch
        end
    elseif a then
        function host.Invoke(...)
            return dispatch("separate", ...)
        end
    elseif b then
        function host.Invoke(...)
            return dispatch("other", ...)
        end
    else
        host.Invoke = dispatch
    end
    return host
end
return attach, mutable
