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

    local isSimilar = require(root.src.Utility.isSimilar)
    local nan = 0 / 0
    local mutable = {}
    local frozen = table.freeze({})
    local calls = 0
    local mt = {__eq = function(a, b)
        calls += 1
        return a.id == b.id
    end}
    local left = setmetatable({id = 1}, mt)
    local right = setmetatable({id = 1}, mt)
    local other = setmetatable({id = 2}, mt)
    local observations = {
        isSimilar(nan, nan), isSimilar(nan, 1), isSimilar(nil, nil),
        isSimilar(mutable, mutable), isSimilar(frozen, frozen),
        isSimilar(left, right), isSimilar(left, other),
    }
    assert(observations[1] and not observations[2] and observations[3])
    assert(not observations[4] and observations[5] and observations[6] and not observations[7] and calls == 2)
    emit("fusion.similarity", observations, calls)

    local formatters = require(root.src.Memory.checkLifetime).formatters
    local attributeReads = {}
    local instance = setmetatable({}, {__index = function(_, key)
        table.insert(attributeReads, key)
        return if key == "Name" then "counter" else nil
    end})
    local bound = setmetatable({}, {__index = function(_, key)
        table.insert(attributeReads, key)
        return if key == "name" then "score" else nil
    end})
    local attr = table.pack(formatters.boundAttribute(instance, bound, "points"))
    local param = table.pack(formatters.parameter({name = "player"}, {name = "count"}, false))
    assert(attr.n == 2 and attr[1] == "The score (bound to the points attribute)" and attr[2] == "the counter instance")
    assert(param.n == 2 and param[1] == "The count parameter" and param[2] == "the player that it was used for")
    assert(#attributeReads == 3 and attributeReads[1] == "Name" and attributeReads[2] == "name" and attributeReads[3] == "name")
    emit("fusion.formatter", attr, param, attributeReads)

    local lerpType = require(root.src.Animation.lerpType)
    local endpoint = {}
    local ratioCases = {lerpType(2, 10, 0.25), lerpType(2, 10, -0.5), lerpType(2, 10, 1.5)}
    assert(ratioCases[1] == 4 and ratioCases[2] == -2 and ratioCases[3] == 14)
    local lower = lerpType(false, endpoint, 0.49)
    local higher = lerpType(false, endpoint, 0.5)
    assert(lower == false and higher == endpoint and lerpType(nil, "end", 0.25) == nil)
    emit("fusion.interpolation-endpoints", ratioCases, lower, higher == endpoint)

    local merge = require(root.src.Utility.merge)
    local effects = {}
    local into = setmetatable({}, {
        __index = function(_, key)
            table.insert(effects, "read:" .. key)
            if key == "collision" then return false end
        end,
        __newindex = function(self, key, value)
            table.insert(effects, "write:" .. key)
            rawset(self, key, value)
        end,
    })
    assert(merge(false, into) == into and #effects == 0)
    local ok, err = pcall(merge, false, into, {collision = "wrong"})
    assert(not ok and type(err) == "string" and string.find(err, "Multiple definitions for 'collision'", 1, true))
    assert(rawget(into, "collision") == nil and #effects == 1 and effects[1] == "read:collision")
    assert(merge(true, into, {collision = 23}) == into and into.collision == 23)
    assert(merge(false, into, {fresh = 31}) == into and into.fresh == 31)
    assert(table.concat(effects, ",") == "read:collision,write:collision,read:fresh,write:fresh")
    emit("fusion.merge-native-guard", effects, into.collision, into.fresh, ok)

    local cleanup = {}
    table.insert(scope, function() table.insert(cleanup, "outer") end)
    local child = Fusion.innerScope(scope)
    table.insert(child, function() table.insert(cleanup, "inner") end)
    Fusion.doCleanup(scope)
    assert(#cleanup == 2 and cleanup[1] == "inner" and cleanup[2] == "outer")
    emit("fusion.cleanup", cleanup)
end
