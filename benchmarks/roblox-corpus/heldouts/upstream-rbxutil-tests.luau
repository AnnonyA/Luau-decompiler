return function(root, requireModule, emit, runtime)
    local services, globals = runtime.services, runtime.fixtureGlobals
    local service = runtime.newInstance("Folder", "ServerScriptService")
    services.ServerScriptService = service
    local testRunner = runtime.newInstance("Folder", "TestRunner", service)
    runtime.link(testRunner, "Test", root.ci.Test)
    local heartbeat = services.RunService.Heartbeat
    local signs, connections = {[heartbeat] = true}, {}
    local function nativeSignal()
        local sign = runtime.signal()
        local connect = sign.Connect
        function sign:Connect(fn)
            local connection = connect(self, fn)
            connections[connection] = true
            return connection
        end
        signs[sign] = true
        return sign
    end
    local workspace
    local function newInstance(className, parent)
        local instance = runtime.newInstance(className, className, parent)
        instance.Destroying = nativeSignal()
        instance.Changed = nativeSignal()
        function instance:Clone()
            local copy = newInstance(self.ClassName)
            copy.Name = self.Name
            return copy
        end
        function instance:Destroy()
            self.Destroying:Fire()
            self.Parent = nil
        end
        function instance:IsDescendantOf(ancestor)
            local current = self.Parent
            while current do
                if current == ancestor or (current == workspace and ancestor == runtime.game) then
                    return true
                end
                current = current.Parent
            end
            return false
        end
        return instance
    end
    workspace = newInstance("Workspace")
    globals.workspace, globals.Instance = workspace, {new = newInstance}
    globals.typeof = function(x)
        if x ~= nil and (type(x) == "table" or type(x) == "userdata") then
            if signs[x] then return "RBXScriptSignal" end
            if connections[x] then return "RBXScriptConnection" end
        end
        return runtime.typeof(x)
    end
    globals.task = table.clone(runtime.task)
    globals.task.wait = function()
        heartbeat:Fire(1 / 60)
        return runtime.task.wait()
    end
    local taskErrors = {}
    globals.task.spawn = function(fn, ...)
        local ok, ret = pcall(runtime.task.spawn, fn, ...)
        if ok then return ret end
        local message = tostring(ret)
        -- Recompiling a spec can move the line from which Trove raises. Keep
        -- the error payload, count, and order; drop only that source location.
        local normalized = message:match("^rbxutil/modules/trove/init%.test%.luau:%d+: (.*)$")
        assert(normalized == "cannot call trove:Add() while cleaning"
               or normalized == "cannot call trove:Remove() while cleaning", message)
        table.insert(taskErrors, normalized)
        return nil
    end
    local now = 0
    globals.os = {clock = function() now += 1 / 60; return now end}
    local Test = requireModule(root.ci.Test)
    local result
    runtime.task.defer(function()
        result = Test.run({root.modules.option, root.modules.signal, root.modules.symbol, root.modules.trove})
    end)
    runtime.drain()
    assert(result ~= nil, "RbxUtil tester did not complete")
    assert(#taskErrors == 2 and taskErrors[1] == "cannot call trove:Add() while cleaning"
        and taskErrors[2] == "cannot call trove:Remove() while cleaning",
        "unexpected Trove scheduled errors")
    emit("rbxutil.task.errors", taskErrors)
    emit("rbxutil.test.results", result.AllPass, result.Output)
    assert(result.AllPass, "RbxUtil upstream tests failed")
end
