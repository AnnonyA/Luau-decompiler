-- Deterministic host subset for these two upstream suites. Not a Studio scheduler.
    local scopes = runtime.fixtureGlobals
    local function isolatedSignal()
        local listeners = {}
        local signal = {}
        function signal:Connect(fn)
            local connection = {Connected = true}
            function connection:Disconnect()
                self.Connected = false
            end
            table.insert(listeners,{listener = fn, connection = connection})
            return connection
        end
        function signal:Fire(...)
            for _, item in ipairs(table.clone(listeners)) do
                if item.connection.Connected then
                    local ok, reason = coroutine.resume(coroutine.create(item.listener),...)
                    if not ok then error(reason,0) end
                end
            end
        end
        return signal
    end
    local kinds = {
        StringValue = {["Value"] = ""},
        IntValue = {["Value"] = 0},
        ObjectValue = {},
        BoolValue = {["Value"] = false},
    }
    scopes.Instance = {new = function(className)
        if className == "BindableEvent" then
            local signal = isolatedSignal()
            return {Event=signal, Fire=function(_, ...) signal:Fire(...) end}
        elseif className == "Folder" then
            local name, last = "Folder", isolatedSignal()
            local methods = {
                GetPropertyChangedSignal=function(_, key)
                    if key ~= "Name" then error("unsupported Folder property " .. key, 0) end
                    return last
                end,
            }
            return setmetatable({}, {
                __index=function(_, key)
                    return if key == "Name" then name else methods[key]
                end,
                __newindex=function(_, key, value)
                    assert(key == "Name")
                    if name ~= value then name = value; last:Fire() end
                end,
            })
        end
        local defaults = assert(kinds[className], "unsupported value class " .. className)
        return {Name="Value", Value=defaults.Value, Destroy=function() end}
    end}
