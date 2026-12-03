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
    local scope = Fusion.scoped(Fusion)
    local goal = scope:Value(0)
    local damping = scope:Value(1)
    local spring = scope:Spring(goal,10,damping)
    assert(Fusion.peek(spring)==0)
    local sites, zeroes = {}, {}
    local watch = spring._stopwatch
    local unpause, zero = watch.unpause, watch.zero
    watch.unpause = function(self)
        table.insert(sites,debug.info(2,"l"))
        return unpause(self)
    end
    watch.zero = function(self)
        table.insert(zeroes,debug.info(2,"l"))
        return zero(self)
    end
    goal:set(10)
    spring:_evaluate()
    assert(#sites==1 and #zeroes==1 and Fusion.peek(spring)==0)
    External.performUpdateStep(0.25)
    local interior=Fusion.peek(spring)
    assert(interior>0 and interior<10)
    damping:set(2)
    spring:_evaluate()
    assert(#sites==2 and #zeroes==2 and spring._activeDamping==2)
    goal:set("discontinuous")
    spring:_evaluate()
    assert(#sites==3 and #zeroes==3 and Fusion.peek(spring)=="discontinuous")
    assert(sites[1]==sites[2] and sites[1]==sites[3] and zeroes[1]==zeroes[2] and zeroes[1]==zeroes[3], "Spring restart call site diverged")
    emit("fusion.spring.native-sites",sites[1]==sites[2],sites[1]==sites[3],zeroes[1]==zeroes[2],zeroes[1]==zeroes[3],interior,Fusion.peek(spring))
    scope:doCleanup()
    assert(spring.scope==nil)

    local tweenScope=Fusion.scoped(Fusion)
    local tweenGoal=tweenScope:Value(0)
    local function linear(duration)
        return {Time=duration, DelayTime=0, Reverses=false, RepeatCount=0,
            EasingStyle="Linear", EasingDirection="In"}
    end
    local tweenInfo=tweenScope:Value(linear(1))
    local tween=tweenScope:Tween(tweenGoal,tweenInfo)
    local timer=tween._stopwatch
    local restart, resets = {}, {}
    local resumeTween, resetTween = timer.unpause, timer.zero
    timer.unpause=function(self)
        table.insert(restart,debug.info(2,"l"))
        return resumeTween(self)
    end
    timer.zero=function(self)
        table.insert(resets,debug.info(2,"l"))
        return resetTween(self)
    end
    local paused={}
    local pauseTween=timer.pause
    timer.pause=function(self)
        table.insert(paused,debug.info(2,"l"))
        return pauseTween(self)
    end
    tweenGoal:set(10)
    assert(#restart==1 and #resets==1)
    External.performUpdateStep(0.5)
    local middle=Fusion.peek(tween)
    assert(middle>0 and middle<10)
    tweenInfo:set(linear(2))
    tween:_evaluate()
    assert(#restart==2 and #resets==2 and Fusion.peek(tween)==middle)
    External.performUpdateStep(3)
    assert(Fusion.peek(tween)==10)
    assert(restart[1]==restart[2] and resets[1]==resets[2], "Tween restart call site diverged")
    emit("fusion.tween.native-sites",restart[1]==restart[2],resets[1]==resets[2],middle,Fusion.peek(tween))
    tween:_evaluate()
    tweenGoal:set("discrete")
    assert(Fusion.peek(tween)=="discrete" and #paused==3)
    assert(paused[1]==paused[2] and paused[2]==paused[3], "Tween pause call site diverged")
    emit("fusion.tween.pause-site",paused[1]==paused[2],paused[2]==paused[3])
    tweenScope:doCleanup()
    assert(tween.scope==nil)
end
