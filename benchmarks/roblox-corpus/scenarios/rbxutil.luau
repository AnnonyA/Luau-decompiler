return function(root, require, emit, runtime)
    local modules = root.modules
    local Trove = require(modules.trove)
    local Option = require(modules.option)
    local TableUtil = require(modules["table-util"])
    local Signal = require(modules.signal)
    local optional = Option.Some(false)
    assert(optional:IsSome() and optional:UnwrapOr(true) == false)
    assert(Option.Wrap(nil):IsNone() and Option.None:UnwrapOr("fallback") == "fallback")
    local mapped = Option.Some(8):AndThen(function(value) return Option.Some(value * 3) end)
    assert(mapped:Contains(24) and mapped:Filter(function(x) return x < 0 end):IsNone())
    emit("option", optional:Unwrap(), mapped:Unwrap(), Option.None:UnwrapOr("fallback"))
    local presentLabel, emptyLabel = tostring(optional), tostring(Option.None)
    assert(presentLabel == "Option<boolean>" and emptyLabel == "Option<None>")
    emit("option-display", presentLabel, emptyLabel)

    local events = {}
    local trove = Trove.new()
    local signal = Signal.new()
    trove:Connect(signal, function(a, b, c)
        table.insert(events, table.pack(a, b, c))
    end)
    signal:Fire("before", nil, 17)
    runtime.drain()
    local function cleanup() table.insert(events, "cleaned") end
    local function popped() table.insert(events, "not expected") end
    assert(trove:Add(cleanup) == cleanup and trove:Add(popped) == popped)
    assert(trove:Pop(popped) and trove:Remove(cleanup) and not trove:Remove(cleanup))
    local nested = trove:Extend()
    nested:Add(function() table.insert(events, "nested") end)
    trove:Clean()
    runtime.drain()
    signal:Fire("after")
    runtime.drain()
    assert(#events == 3 and events[1].n == 3 and events[1][3] == 17)
    assert(events[2] == "cleaned" and events[3] == "nested")
    emit("cleanup", events)

    -- Invalid objects must stop at the first failing predicate. Returning a
    -- fake member through __index makes an eager validation observable.
    local invalid = Trove.new()
    local reads = {}
    local proxy = setmetatable({}, {__index = function(_, key)
        table.insert(reads, key)
        return if key == "getStatus" then function() return "Started" end else nil
    end})
    local ok, diagnostic = pcall(function() invalid:AddPromise(proxy) end)
    assert(not ok and string.find(tostring(diagnostic), "did not receive a promise as an argument", 1, true))
    local promiseReads = table.concat(reads, ",")
    assert(promiseReads == "getStatus,finally")

    table.clear(reads)
    local fakeSignal = setmetatable({}, {__index = function(_, key)
        table.insert(reads, key)
        return nil
    end})
    ok, diagnostic = pcall(function() invalid:Connect(fakeSignal, function() error("unexpected callback") end) end)
    assert(not ok and string.find(tostring(diagnostic), "did not receive a signal as an argument", 1, true))
    local signalReads = table.concat(reads, ",")
    assert(signalReads == "Connect")

    table.clear(reads)
    local noCleanup = setmetatable({}, {__index = function(_, key)
        table.insert(reads, key)
        return nil
    end})
    ok, diagnostic = pcall(function() invalid:Add(noCleanup) end)
    assert(not ok and string.find(tostring(diagnostic), "failed to get cleanup function", 1, true))
    local cleanupReads = table.concat(reads, ",")
    assert(cleanupReads == "Destroy,Disconnect,destroy,disconnect")
    emit("trove.invalid-guards", promiseReads, signalReads, cleanupReads)

    local original = {outer = {v = 13}, list = {false, 7}}
    local copy = TableUtil.Copy(original, true)
    assert(copy ~= original and copy.outer ~= original.outer)
    copy.outer.v = 91
    assert(original.outer.v == 13)
    emit("table-copy", original, copy)
end
