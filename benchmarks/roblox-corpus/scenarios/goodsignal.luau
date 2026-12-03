return function(root, require, emit, runtime)
    local Signal = require(root.src)
    local sig = Signal.new()
    local observations = {}
    local connection = sig:Connect(function(...)
        table.insert(observations, table.pack(...))
    end)
    local once = 0
    sig:Once(function() once += 1 end)
    sig:Fire("one", nil, 3, nil)
    sig:Fire("two", nil, 4, nil)
    connection:Disconnect()
    sig:Fire("ignored")
    runtime.drain()
    assert(once == 1 and #observations == 2)
    assert(observations[1].n == 4 and observations[2][3] == 4)
    emit("connections", observations, once)
    local waited
    runtime.task.spawn(function() waited = table.pack(sig:Wait()) end)
    sig:Fire("wait", nil, 5, nil)
    runtime.drain()
    assert(waited and waited.n == 4 and waited[3] == 5)
    emit("wait", waited)
end
