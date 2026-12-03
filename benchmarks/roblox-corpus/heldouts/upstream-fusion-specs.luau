return function(root, requireModule, emit, runtime)
    local services, globals = runtime.services, runtime.fixtureGlobals
    services.TweenService = {}
    services.TestService = {Error = function(_, message) error(message) end}
    runtime.link(services.ReplicatedStorage, "Fusion", root.src)
    globals.Enum = {
        ZIndexBehavior = {Sibling = "ZIndexBehavior.Sibling"},
        SurfaceGuiSizingMode = {PixelsPerStud = "SurfaceGuiSizingMode.PixelsPerStud"},
        Font = {SourceSans = "Font.SourceSans"},
        SurfaceType = {Smooth = "SurfaceType.Smooth"},
    }
    globals.Color3 = {new = function(r, g, b) return table.freeze({R = r, G = g, B = b}) end}
    globals.Vector3 = {one = vector.create(1, 1, 1)}
    globals._G = {}
    local logicalTime = 0
    globals.os = {clock = function()
        logicalTime += 0.000001
        return logicalTime
    end}
    local External = requireModule(root.src.External)
    local SpecExternal = requireModule(root.test.SpecExternal)
    local TestEZ = requireModule(root.test.TestEZ)
    local TestEnum = requireModule(root.test.TestEZ.TestEnum)
    External.safetyTimerMultiplier = 1 / 20
    External.setExternalProvider(SpecExternal)
    local rootList = {}
    for _, name in ipairs(suiteFiles) do
        local node = root
        for _, component in ipairs(string.split(name, "/")) do
            node = assert(node[component], name)
        end
        table.insert(rootList, node)
    end
    local results
    SpecExternal.doTaskDeferred(function()
        results = TestEZ.TestBootstrap:run(rootList, {report = function() end})
    end)
    SpecExternal.step(0)
    assert(results, "Fusion upstream test scheduler did not complete")
    for _, err in ipairs(results.errors) do
        print("FAIL", err)
    end
    results:visitAllNodes(function(node)
        if node.planNode.type == TestEnum.NodeType.It then
            emit("fusion.spec.case", node.planNode.phrase, node.status)
        end
    end)
    emit("fusion.spec.summary", #rootList, results.successCount, results.failureCount, results.skippedCount)
    assert(results.failureCount == 0 and #results.errors == 0, "Fusion upstream tests failed")
end
