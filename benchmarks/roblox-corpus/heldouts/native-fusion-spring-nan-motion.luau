return function(root, requireModule, emit, runtime)
    runtime.services.TweenService = {GetValue = function(_, progress, style, direction)
        assert(style == "Linear" and direction == "In")
        assert(progress >= 0 and progress <= 1)
        return progress
    end}
    local globals = runtime.fixtureGlobals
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
    local Fusion = requireModule(root.src)
    local External = requireModule(root.src.External)
    local sites, displaced = {}, {}
    local a,b,c,d = requireModule(root.src.Animation.springCoefficients)(1,1,1)
    assert(a>0 and b>0 and c<0 and d==0)
    External.logWarn = function(key)
        assert(key == "springNanMotion")
        local distance, velocity = displaced[1]*a+displaced[2]*b, displaced[1]*c+displaced[2]*d
        table.insert(sites, {debug.info(2, "l"), distance ~= distance, velocity ~= velocity})
    end
    local function exercise(epoch,start)
        External.performUpdateStep(epoch)
        local scope=Fusion.scoped(Fusion)
        local goal=scope:Value(0)
        local spring=scope:Spring(goal,1,1)
        goal:set(10)
        spring:_evaluate()
        assert(spring._activeType=="number" and spring._activeTargetP[1]==10)
        spring._activeStartP={start}
        spring._activeStartV={math.huge}
        displaced={start-10,math.huge}
        External.performUpdateStep(epoch+1)
        local value=Fusion.peek(spring)
        assert(value==10 and spring._activeLatestV[1]==0)
        scope:doCleanup()
        assert(spring.scope==nil)
    end
    exercise(0,-math.huge)
    exercise(2,10)
    assert(#sites==2 and sites[1][2] and sites[1][3] and not sites[2][2] and sites[2][3])
    emit("fusion.spring.nan-motion",sites[1][1]==sites[2][1],sites[1][2],sites[2][2])
end
