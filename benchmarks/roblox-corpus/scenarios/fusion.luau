return function(root, require, emit, runtime)
    -- Fusion imports TweenService, but these cases do not run Roblox rendering or easing.
    runtime.services.TweenService = {}
    local globals = runtime.fixtureGlobals
    -- Values sufficient for loading the defaults, not for rendering an Instance.
    globals.Enum = {
        ZIndexBehavior = {Sibling = "ZIndexBehavior.Sibling"},
        SurfaceGuiSizingMode = {PixelsPerStud = "SurfaceGuiSizingMode.PixelsPerStud"},
        Font = {SourceSans = "Font.SourceSans"},
        SurfaceType = {Smooth = "SurfaceType.Smooth"},
    }
    globals.Color3 = {new = function(r, g, b) return table.freeze({R = r, G = g, B = b}) end}
    globals.Vector3 = {one = vector.create(1, 1, 1)}
    local logicalTime = 0
    globals.os = {clock = function()
        logicalTime += 0.000001
        return logicalTime
    end}
    local Fusion = require(root.src)
    local scope = Fusion.scoped(Fusion)
    local input = scope:Value(2)
    local scale = scope:Value(3)
    local enabled = scope:Value(true)
    local evaluations = 0
    local value = scope:Computed(function(use)
        evaluations += 1
        return if use(enabled) then use(input) * use(scale) else use(input)
    end)
    assert(Fusion.peek(value) == 6)
    local observed = {}
    local observer = scope:Observer(value)
    local disconnect = observer:onBind(function()
        table.insert(observed, Fusion.peek(value))
    end)
    input:set(4)
    assert(Fusion.peek(value) == 12)
    enabled:set(false)
    assert(Fusion.peek(value) == 4)
    local before = evaluations
    scale:set(13)
    assert(Fusion.peek(value) == 4 and evaluations == before)
    disconnect()
    input:set(5)
    assert(Fusion.peek(value) == 5)
    runtime.flush()
    assert(#observed == 3 and observed[1] == 6 and observed[2] == 12 and observed[3] == 4)
    emit("fusion.dynamic-dependencies", observed, evaluations, Fusion.peek(value))

    local records = scope:Value({alpha = 2, beta = 3})
    local squared = scope:ForPairs(records, function(_, _, k, v)
        return k .. "!", v * v
    end)
    local first = Fusion.peek(squared)
    assert(first["alpha!"] == 4 and first["beta!"] == 9)
    records:set({beta = 3, gamma = 5})
    local second = Fusion.peek(squared)
    assert(second["alpha!"] == nil and second["beta!"] == 9 and second["gamma!"] == 25)
    emit("fusion.keyed-update", second)

    local srgb = require(root.src.Colour.sRGB)
    local reads = {}
    local linear = setmetatable({}, {__index = function(_, key)
        table.insert(reads, key)
        return if key == "R" then 0.001 elseif key == "G" then 0.4 else 0.85
    end})
    local converted = srgb.fromLinear(linear)
    local inverse = srgb.toLinear(converted)
    assert(table.concat(reads, "") == "RGB" and math.abs(inverse.R - 0.001) < 1e-12)
    assert(math.abs(inverse.G - 0.4) < 1e-12 and math.abs(inverse.B - 0.85) < 1e-12)
    emit("fusion.inlined-colour", reads, converted, inverse)

    local cleanup = {}
    table.insert(scope, function() table.insert(cleanup, "outer") end)
    local child = Fusion.innerScope(scope)
    table.insert(child, function() table.insert(cleanup, "inner") end)
    Fusion.doCleanup(scope)
    assert(#cleanup == 2 and cleanup[1] == "inner" and cleanup[2] == "outer")
    emit("fusion.cleanup", cleanup)
end
