return function(root, require, emit, ctx)
    local scriptNode = root.modules["typed-remote"]
    local player = ctx.services.Players.LocalPlayer
    local parent = ctx.newInstance("Folder", "Remotes", ctx.services.ReplicatedStorage)
    local Remote = require(scriptNode)
    assert(require(scriptNode) == Remote and table.isfrozen(Remote))
    local builders = table.pack(Remote.parent(parent))
    local repeatBuilders = table.pack(Remote.parent(parent))
    assert(builders.n == 3 and repeatBuilders.n == 3)
    local rf, re, ure = builders[1]("Query"), builders[2]("Reliable"), builders[3]("Unreliable")
    local df, de, du = Remote.func("DefaultQuery"), Remote.event("DefaultEvent"), Remote.unreliableEvent("DefaultUnreliable")
    assert(rf.Name == "Query" and re.Name == "Reliable" and ure.Name == "Unreliable")
    assert(rf:IsA("RemoteFunction") and re:IsA("RemoteEvent") and ure:IsA("UnreliableRemoteEvent"))
    assert(rf.Parent == parent and re.Parent == parent and ure.Parent == parent)
    assert(parent:FindFirstChild("Query") == rf and parent:FindFirstChild("Reliable") == re and parent:FindFirstChild("Unreliable") == ure)
    assert(df.Parent == scriptNode and de.Parent == scriptNode and du.Parent == scriptNode)
    emit("typed-remote.server-builders", rf.ClassName, re.ClassName, ure.ClassName,
        builders[1] == repeatBuilders[1], builders[2] == repeatBuilders[2], builders[3] == repeatBuilders[3])
    emit("typed-remote.server-defaults", df.ClassName, de.ClassName, du.ClassName, #scriptNode:GetChildren())

    local calls = {}
    rf.OnServerInvoke = function(source, ...)
        assert(source == player)
        local input = table.pack(...)
        assert(input.n == 4 and input[1] == "query" and input[2] == nil and input[3] == 7 and input[4] == nil)
        return nil, input[3], input[1], nil
    end
    local conn = re.OnServerEvent:Connect(function(source, ...)
        assert(source == player)
        table.insert(calls, table.pack(...))
    end)
    ure.OnClientEvent:Connect(function(...)
        table.insert(calls, table.pack(...))
    end)

    ctx.setRealm("client")
    local Client = require(scriptNode)
    assert(require(scriptNode) == Client and table.isfrozen(Client))
    local clients = table.pack(Client.parent(parent))
    assert(clients.n == 3 and clients[1]("Query") == rf and clients[2]("Reliable") == re and clients[3]("Unreliable") == ure)
    assert(Client.func("DefaultQuery") == df and Client.event("DefaultEvent") == de and Client.unreliableEvent("DefaultUnreliable") == du)
    emit("typed-remote.client-existing", #parent:GetChildren(), #scriptNode:GetChildren(), Client == Remote)

    local result = table.pack(clients[1]("Query"):InvokeServer("query", nil, 7, nil))
    assert(result.n == 4 and result[1] == nil and result[2] == 7 and result[3] == "query" and result[4] == nil)
    emit("typed-remote.mock-rpc", result)

    clients[2]("Reliable"):FireServer("before", nil, 5, nil)
    ctx.drain()
    conn:Disconnect()
    clients[2]("Reliable"):FireServer("ignored")
    ctx.setRealm("server")
    ure:FireClient(player, nil, "client", nil)
    ctx.drain()
    assert(#calls == 2 and calls[1].n == 4 and calls[1][1] == "before" and calls[1][3] == 5)
    assert(calls[2].n == 3 and calls[2][1] == nil and calls[2][2] == "client")
    emit("typed-remote.mock-event-order", calls)

    ctx.setRealm("client")
    local function rejects(fn, name, message)
        local ok, err = pcall(fn, name)
        assert(not ok and type(err) == "string" and string.find(err, message, 1, true))
    end
    rejects(clients[1], "Reliable", "expected remote function")
    rejects(clients[2], "Unreliable", "expected remote event")
    rejects(clients[3], "Query", "expected unreliable remote event")
    rejects(clients[2], "Absent", "missing child: Absent")
    emit("typed-remote.client-rejections", "wrong-function", "wrong-event", "wrong-unreliable", "missing")
end
