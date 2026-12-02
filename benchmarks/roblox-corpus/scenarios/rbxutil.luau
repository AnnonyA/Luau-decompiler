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

    local original = {outer = {v = 13}, list = {false, 7}}
    local copy = TableUtil.Copy(original, true)
    assert(copy ~= original and copy.outer ~= original.outer)
    copy.outer.v = 91
    assert(original.outer.v == 13)
    emit("table-copy", original, copy)
end
