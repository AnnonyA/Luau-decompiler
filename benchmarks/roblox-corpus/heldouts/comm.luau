return function(root, require, emit, ctx)
    local module = root.modules.comm
    local player = ctx.services.Players.LocalPlayer
    local parent = ctx.newInstance("Folder", "MiddlewareFixture", ctx.services.ReplicatedStorage)
    local sentinel = {}
    local server = require(module).Server
    local calls = {}

    server.BindFunction(parent, "Echo", function(sender, ...)
        assert(sender == player)
        local input = table.pack(...)
        table.insert(calls, {"echo", input})
        return nil, table.unpack(input, 1, input.n)
    end)
    server.BindFunction(parent, "Denied", function()
        error("server filter failed to stop the handler")
    end, {function(sender, input)
        assert(sender == player and input.n == 2 and input[1] == "stop" and input[2] == nil)
        table.insert(calls, {"server-denied"})
        return false, "blocked", nil, 17, nil
    end})
    server.BindFunction(parent, "Throw", function()
        error(sentinel, 0)
    end)

    ctx.setRealm("client")
    local client = require(module).Client
    local Promise = require(root.modules.Promise)
    local raw = client.GetFunction(parent, "Echo", false)
    local reply = table.pack(raw("raw", nil, 5, nil))
    assert(reply.n == 5 and reply[1] == nil and reply[2] == "raw" and reply[4] == 5 and reply[5] == nil)
    emit("comm.raw", reply)

    local blocked = client.GetFunction(parent, "Denied", false)
    local denial = table.pack(blocked("stop", nil))
    assert(denial.n == 4 and denial[1] == "blocked" and denial[2] == nil and denial[3] == 17 and denial[4] == nil)
    assert(calls[2][1] == "server-denied")
    emit("comm.server-denied", denial)

    local outgoing = client.GetFunction(parent, "Echo", false, nil, {function(args)
        assert(args[1] == "replace")
        table.insert(calls, {"client-replacement"})
        return false, "substitution", nil, 23, nil
    end})
    local replaced = table.pack(outgoing("replace"))
    assert(replaced.n == 5 and replaced[2] == "substitution" and replaced[4] == 23 and replaced[5] == nil)
    assert(calls[3][1] == "client-replacement" and calls[4][1] == "echo" and calls[4][2].n == 4)
    emit("comm.client-outbound", calls[3], calls[4], replaced)

    local incoming = {function(result)
        assert(result.n == 4 and result[1] == nil and result[3] == 9 and result[4] == nil)
        table.insert(calls, {"client-inbound"})
        return false, nil, "client-rewrite", nil
    end}
    local sync = client.GetFunction(parent, "Echo", false, incoming)
    local rewrite = table.pack(sync("sync", 9, nil))
    assert(rewrite.n == 3 and rewrite[1] == nil and rewrite[2] == "client-rewrite" and rewrite[3] == nil)
    assert(calls[5][1] == "echo" and calls[6][1] == "client-inbound")
    emit("comm.client-inbound-sync", rewrite)

    local asyncFiltered = client.GetFunction(parent, "Echo", true, incoming)
    local stopped = asyncFiltered("async-filtered", 9, nil)
    ctx.drain()
    -- In this pinned implementation the early return ends the Promise
    -- executor without settling it. Preserve that behavior, then cancel.
    assert(stopped:getStatus() == Promise.Status.Started)
    assert(calls[7][1] == "echo" and calls[8][1] == "client-inbound")
    local status = stopped:getStatus()
    stopped:cancel()
    assert(stopped:getStatus() == Promise.Status.Cancelled)
    emit("comm.client-inbound-promise", status, stopped:getStatus())

    local asyncRaw = client.GetFunction(parent, "Echo", true)
    local resolved
    asyncRaw("async-raw", nil, nil):andThen(function(...)
        resolved = table.pack(...)
    end)
    ctx.drain()
    assert(resolved and resolved.n == 4 and resolved[1] == nil and resolved[2] == "async-raw" and resolved[4] == nil)
    emit("comm.open-promise", resolved)

    local failed = client.GetFunction(parent, "Throw", true)
    local rejected
    failed():catch(function(value)
        rejected = value
    end)
    ctx.drain()
    local throwing = client.GetFunction(parent, "Throw", false)
    local ok, detail = pcall(throwing)
    assert(rejected == sentinel and not ok and detail == sentinel)
    emit("comm.error-identity", rejected == sentinel, detail == sentinel)
end
