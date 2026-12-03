-- Execute the actual pinned server/client smoke scripts, not rewritten test source.
return function(root, require, emit, runtime)
    local mounted = runtime.newInstance("Folder", "Test", runtime.services.ReplicatedStorage)
    runtime.link(mounted, "Knit", root.src)
    local lines = {}
    runtime.observeScriptPrint(function(label, ...)
        local count, values = select("#", ...), {}
        for i=1,count do
            local value = select(i, ...)
            if runtime.typeof(value) == "Instance" then value = "Instance:" .. value.ClassName .. ":" .. value.Name end
            values[i] = value
        end
        if label == "Result from server:" or label == "Got event from server:" or label == "TestProperty value:" then
            lines[label] = values[1]
        elseif label == "KnitServer started" or label == "KnitClient started" then
            lines[label] = true
        end
        emit("knit-upstream.print", label, table.unpack(values,1,count))
    end)
    runtime.setRealm("server")
    require(root.test.server["KnitServerTest.server"])
    runtime.flush()
    runtime.setRealm("client")
    require(root.test.client["KnitClientTest.client"])
    runtime.flush()
    assert(lines["KnitServer started"] and lines["KnitClient started"])
    assert(lines["Result from server:"] == "HELLO WORLD FROM CLIENT")
    assert(lines["Got event from server:"] == "hello")
    assert(lines["TestProperty value:"] == "Hello")
    emit("knit-upstream.complete", lines)
end
